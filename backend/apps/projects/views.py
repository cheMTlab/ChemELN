"""Project Organizer API, under /api/organizer/ (docs/project-organizer.md §8).

Basic project CRUD stays at /api/projects/ (eln); this adds the Organizer's view of a project
(progress, health, members) and what only the PI changes (settings, members).
"""

from django.db import transaction
from django.db.models import Count, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema, inline_serializer
from rest_framework import generics, mixins, permissions, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, MultiPartParser
from rest_framework.response import Response

from apps.accounts.models import User
from apps.eln.models import Project
from apps.eln.permissions import can_manage_project, can_read_project, readable_projects
from apps.orgs.models import Membership, Role

from . import access, compounds, daywork, ideas, integration, services
from .models import (
    ActivityKind,
    CharacterisationRequest,
    CharRequestStatus,
    Collaborator,
    DayPlan,
    ExternalSample,
    FixedBlock,
    GeneralProcedure,
    Idea,
    IdeaStatus,
    JournalProfile,
    Milestone,
    Paper,
    ProcedureApproval,
    ProjectCompound,
    ProjectMember,
    ProjectProfile,
    RouteNode,
    ScopeEntry,
    ScopeSet,
    SubmissionDocument,
    SubmissionRound,
    Task,
    TaskStatus,
    TrainingItem,
    TrainingRecord,
)
from .serializers import (
    DOI_RE,
    ActivityKindSerializer,
    ApprovalSerializer,
    CharRequestCreateSerializer,
    CharRequestSerializer,
    CollaboratorSerializer,
    DayPlanSerializer,
    DoiLookupSerializer,
    ExternalSampleSerializer,
    FixedBlockSerializer,
    GeneralProcedureSerializer,
    IdeaCommentSerializer,
    IdeaMoveSerializer,
    IdeaSerializer,
    JournalProfileSerializer,
    MilestoneSerializer,
    OrganizerProjectSerializer,
    PaperSerializer,
    ProjectCompoundCreateSerializer,
    ProjectCompoundSerializer,
    ProjectMemberSerializer,
    ProjectPersonSerializer,
    ProjectProfileSerializer,
    ReagentSerializer,
    ReportSerializer,
    RouteNodeSerializer,
    ScopeEntrySerializer,
    ScopeSetSerializer,
    ScreenSummarySerializer,
    SiDataSerializer,
    SnapshotSerializer,
    SubmissionDocumentSerializer,
    SubmissionRoundSerializer,
    TaskSerializer,
    TrainingItemSerializer,
    TrainingStatusSerializer,
    WorkProfileSerializer,
)


@extend_schema(
    parameters=[
        OpenApiParameter("group", str),
        OpenApiParameter("status", str, description="active, on_hold, archived"),
        OpenApiParameter("mine", bool, description="Only projects I am a member of"),
    ]
)
class OrganizerProjectViewSet(viewsets.ReadOnlyModelViewSet):
    """Projects with their progress, health and members. PIs, PostDocs and PhDs see every
    project of their groups; students only the ones they are assigned to."""

    serializer_class = OrganizerProjectSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        qs = readable_projects(
            Project.objects.select_related("group", "organizer").annotate(
                experiment_count=Count("experiments")
            ),
            self.request.user,
        ).order_by("status", "name")
        p = self.request.query_params
        if g := p.get("group"):
            qs = qs.filter(group=g)
        if s := p.get("status"):
            qs = qs.filter(status=s)
        if p.get("mine") in ("1", "true"):
            qs = qs.filter(members__user=self.request.user)
        return qs

    def _closing(self, request):
        from apps.orgs.permissions import is_pi

        project = self.get_object()
        if not is_pi(request.user, project.group):
            raise PermissionDenied("Only the group's PI (or an administrator) does this.")
        return project, ProjectProfile.for_project(project)

    def _done(self, project):
        project.refresh_from_db()
        return Response(self.get_serializer(project).data)

    @extend_schema(
        request=inline_serializer(
            "ProjectClose", {"closed_on": serializers.DateField(required=False)}
        ),
        responses=OrganizerProjectSerializer,
    )
    @action(detail=True, methods=["post"])
    def close(self, request, pk=None):
        """Close the project: the end date (today unless given) and the percentage reached are
        kept. It stays editable until it is signed and archived."""
        from .services import summary

        project, pr = self._closing(request)
        if pr.is_sealed:
            raise ValidationError({"detail": "This project is signed and archived."})
        s = serializers.DateField(required=False)
        day = (
            s.to_internal_value(request.data["closed_on"])
            if request.data.get("closed_on")
            else None
        )
        pr.closed_on = day or timezone.localdate()
        pr.closed_percent = summary(project)["percent"]
        pr.closed_by = request.user
        pr.save(update_fields=["closed_on", "closed_percent", "closed_by", "updated_at"])
        project.status = "completed"
        project.save(update_fields=["status", "updated_at"])
        return self._done(project)

    @extend_schema(request=None, responses=OrganizerProjectSerializer)
    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        """Undo closing (only before the project is signed)."""
        project, pr = self._closing(request)
        if pr.is_sealed:
            raise ValidationError({"detail": "This project is signed and archived."})
        pr.closed_on = pr.closed_percent = pr.closed_by = None
        pr.save(update_fields=["closed_on", "closed_percent", "closed_by", "updated_at"])
        project.status = "active"
        project.save(update_fields=["status", "updated_at"])
        return self._done(project)

    @extend_schema(request=None, responses=OrganizerProjectSerializer)
    @action(detail=True, methods=["post"])
    def sign(self, request, pk=None):
        """Sign and archive a closed project: from now on nothing in it changes."""
        project, pr = self._closing(request)
        if pr.is_sealed:
            raise ValidationError({"detail": "Already signed and archived."})
        if pr.closed_on is None:
            raise ValidationError({"detail": "Close the project first."})
        pr.signed_at, pr.signed_by = timezone.now(), request.user
        pr.save(update_fields=["signed_at", "signed_by", "updated_at"])
        project.status = "archived"
        project.save(update_fields=["status", "updated_at"])
        return self._done(project)

    @extend_schema(request=None, responses=OrganizerProjectSerializer)
    @action(detail=True, methods=["post"])
    def unseal(self, request, pk=None):
        """Administrators only: take the signature off, the project is closed again."""
        project = self.get_object()
        if not request.user.is_staff:
            raise PermissionDenied("Only an administrator removes a signature.")
        pr = ProjectProfile.for_project(project)
        pr.signed_at = pr.signed_by = None
        pr.save(update_fields=["signed_at", "signed_by", "updated_at"])
        project.status = "completed" if pr.closed_on else "active"
        project.save(update_fields=["status", "updated_at"])
        return self._done(project)

    @extend_schema(request=ProjectProfileSerializer, responses=OrganizerProjectSerializer)
    @action(detail=True, methods=["patch"])
    def profile(self, request, pk=None):
        """The PI's settings: colour, goal, deadline, weights, a manual percentage."""
        project = self.get_object()
        if not can_manage_project(request.user, project):
            raise PermissionDenied("Only the group's PI changes a project's settings.")
        profile = ProjectProfile.for_project(project)
        s = ProjectProfileSerializer(profile, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        extra = {}
        if "progress_override" in s.validated_data:
            if s.validated_data["progress_override"] is None:
                extra = {"override_by": None, "override_at": None, "override_note": ""}
            else:
                extra = {"override_by": request.user, "override_at": timezone.now()}
        s.save(**extra)
        project.refresh_from_db()
        return Response(self.get_serializer(project).data)

    @extend_schema(responses=SnapshotSerializer(many=True))
    @action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        """Daily percentages, for the trend chart."""
        return Response(
            SnapshotSerializer(self.get_object().progress_snapshots.all(), many=True).data
        )

    @extend_schema(responses=ScreenSummarySerializer(many=True))
    @action(detail=True, methods=["get"])
    def screens(self, request, pk=None):
        """Screening campaigns of the project with the best condition found so far."""
        return Response(
            ScreenSummarySerializer(services.screens(self.get_object()), many=True).data
        )

    @extend_schema(
        parameters=[
            OpenApiParameter("week", str, description="Any day of the week (default: this week)")
        ],
        responses=ReportSerializer,
    )
    @action(detail=True, methods=["get"])
    def report(self, request, pk=None):
        """Weekly report per person (done, failed, next; new compounds), in Markdown."""
        from datetime import date as _date
        from datetime import timedelta

        v = request.query_params.get("week")
        try:
            day = _date.fromisoformat(v) if v else timezone.localdate()
        except ValueError as e:
            raise ValidationError({"week": "YYYY-MM-DD"}) from e
        monday = day - timedelta(days=day.weekday())
        return Response(
            {"week": monday, "markdown": services.weekly_report(self.get_object(), monday)}
        )

    @extend_schema(responses=SiDataSerializer)
    @action(detail=True, methods=["get"], url_path="si-data")
    def si_data(self, request, pk=None):
        """Everything the Supporting Information needs, in compound-number order, with the
        journal checklist of each compound and a report of what is missing."""
        return Response(compounds.si_data(self.get_object()))

    @extend_schema(
        parameters=[
            OpenApiParameter(
                "idea", str, description="Whom you may give this idea to when approving it"
            )
        ],
        responses=ProjectPersonSerializer(many=True),
    )
    @action(detail=True, methods=["get"])
    def people(self, request, pk=None):
        """Who can see the project (to address ideas to), and to whom you may give work."""
        project = self.get_object()
        idea = None
        if v := request.query_params.get("idea"):
            idea = Idea.objects.filter(pk=v, project=project).first()
        members = set(project.members.values_list("user_id", flat=True))
        roles = dict(Membership.objects.filter(group=project.group).values_list("user_id", "role"))
        out = []
        for u in User.objects.filter(pk__in=roles, is_active=True).order_by("last_name", "email"):
            role = roles[u.pk]
            if role in (Role.TECHNICIAN, Role.IT) or not can_read_project(u, project):
                continue
            out.append(
                {
                    "id": u.pk,
                    "name": u.display_name,
                    "role": role,
                    "member": u.pk in members,
                    "can_assign": (
                        access.can_assign_on_accept(request.user, u, idea)
                        if idea is not None
                        else access.can_assign(request.user, u, project)
                    ),
                }
            )
        return Response(ProjectPersonSerializer(out, many=True).data)


@extend_schema(parameters=[OpenApiParameter("project", str), OpenApiParameter("user", str)])
class ProjectMemberViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Who works on which project. Everyone who sees the project sees its members; the
    group's PI adds, changes and removes them."""

    serializer_class = ProjectMemberSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        visible = readable_projects(Project.objects.all(), self.request.user)
        qs = ProjectMember.objects.filter(project__in=visible).select_related(
            "user", "supervisor", "project"
        )
        p = self.request.query_params
        if v := p.get("project"):
            qs = qs.filter(project=v)
        if v := p.get("user"):
            qs = qs.filter(user=v)
        return qs

    def _check(self, project):
        if not can_manage_project(self.request.user, project):
            raise PermissionDenied("Only the group's PI chooses who works on a project.")

    def perform_create(self, serializer):
        self._check(serializer.validated_data["project"])
        serializer.save(added_by=self.request.user)

    def perform_update(self, serializer):
        self._check(serializer.instance.project)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.project)
        # students they supervise in this project lose their supervisor, not their place
        ProjectMember.objects.filter(project=instance.project, supervisor=instance.user).update(
            supervisor=None
        )
        instance.delete()


@extend_schema(
    parameters=[
        OpenApiParameter("project", str),
        OpenApiParameter("status", str, description="One status, or several separated by commas"),
        OpenApiParameter("kind", str),
        OpenApiParameter("box", str, description="to_me, from_me or mine (either)"),
        OpenApiParameter("q", str),
    ]
)
class IdeaViewSet(viewsets.ModelViewSet):
    """The ideas board. Everyone who sees a project sees its ideas; people who work on it
    write them. Ideas go down as work (only to people you may assign) or up as proposals."""

    serializer_class = IdeaSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        qs = (
            Idea.objects.filter(project__in=readable_projects(Project.objects.all(), user))
            .select_related("project__group", "author", "assignee", "decided_by")
            .prefetch_related("recipients")
            .annotate(comment_count=Count("comments", distinct=True))
        )
        p = self.request.query_params
        if v := p.get("project"):
            qs = qs.filter(project=v)
        if v := p.get("status"):
            qs = qs.filter(status__in=v.split(","))
        if v := p.get("kind"):
            qs = qs.filter(kind=v)
        box = p.get("box")
        to_me = Q(recipients=user) | Q(assignee=user)
        if box == "to_me":
            qs = qs.filter(to_me).distinct()
        elif box == "from_me":
            qs = qs.filter(author=user)
        elif box == "mine":
            qs = qs.filter(to_me | Q(author=user)).distinct()
        if q := p.get("q"):
            qs = qs.filter(Q(title__icontains=q) | Q(text__icontains=q))
        return qs

    def _people(self, serializer, project):
        recipients = serializer.validated_data.get("recipients")
        if recipients is None and serializer.instance:
            recipients = list(serializer.instance.recipients.all())
        assignee = serializer.validated_data.get(
            "assignee", getattr(serializer.instance, "assignee", None)
        )
        try:
            ideas.check_people(self.request.user, project, recipients or [], assignee)
        except ideas.IdeaError as e:
            raise ValidationError({"detail": str(e)}) from e

    def perform_create(self, serializer):
        self._people(serializer, serializer.validated_data["project"])
        idea = serializer.save(author=self.request.user)
        ideas.created(idea, self.request.user)

    def perform_update(self, serializer):
        idea = serializer.instance
        if not access.can_edit(self.request.user, idea):
            raise PermissionDenied("Only the author (before a decision) or the PI edits an idea.")
        if "assignee" in serializer.validated_data or "recipients" in serializer.validated_data:
            self._people(serializer, idea.project)
        serializer.save()

    def perform_destroy(self, instance):
        user = self.request.user
        mine = instance.author_id == user.id and instance.status == IdeaStatus.PROPOSED
        if not (mine or user.is_staff or access.is_pi(user, instance.project.group)):
            raise PermissionDenied(
                "An idea is withdrawn by its author before anyone answers; "
                "after that it is parked or rejected, not deleted."
            )
        instance.delete()

    @extend_schema(request=IdeaMoveSerializer, responses=IdeaSerializer)
    @action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        """Move the idea: {to, reason (reject/park), outcome (done/failed), assignee (accept)}."""
        idea = self.get_object()
        s = IdeaMoveSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        assignee = get_object_or_404(User, pk=d["assignee"]) if d.get("assignee") else None
        try:
            ideas.move(idea, request.user, d["to"], d["reason"], d["outcome"], assignee)
        except ideas.IdeaError as e:
            raise ValidationError({"detail": str(e)}) from e
        return Response(self.get_serializer(self.get_queryset().get(pk=idea.pk)).data)

    @extend_schema(methods=["GET"], request=None, responses=IdeaCommentSerializer(many=True))
    @extend_schema(methods=["POST"], request=IdeaCommentSerializer, responses=IdeaCommentSerializer)
    @action(detail=True, methods=["get", "post"])
    def comments(self, request, pk=None):
        """The discussion of an idea. Commenting on a new idea opens the discussion."""
        idea = self.get_object()
        if request.method == "GET":
            rows = idea.comments.select_related("author")
            return Response(IdeaCommentSerializer(rows, many=True).data)
        try:
            c = ideas.comment(idea, request.user, str(request.data.get("text", "")))
        except ideas.IdeaError as e:
            raise ValidationError({"detail": str(e)}) from e
        return Response(IdeaCommentSerializer(c).data, status=201)


@extend_schema(
    parameters=[
        OpenApiParameter("project", str),
        OpenApiParameter("assignee", str, description="A user id, or 'me'"),
        OpenApiParameter("status", str, description="One status, or several separated by commas"),
        OpenApiParameter("experiment", str, description="Tasks about this experiment"),
        OpenApiParameter("campaign", str, description="Tasks about this screening campaign"),
        OpenApiParameter("compute_job", str, description="Tasks about this calculation"),
    ]
)
class TaskViewSet(viewsets.ModelViewSet):
    """Tasks of the projects you can see. You add tasks for yourself in the projects you work
    on, and for the people you may assign work to (docs/project-organizer.md §1)."""

    serializer_class = TaskSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        qs = (
            Task.objects.filter(project__in=readable_projects(Project.objects.all(), user))
            .select_related(
                "project__group",
                "assignee",
                "kind",
                "experiment",
                "compute_job",
                "idea",
                "char_request__assignee",
                "char_request__experiment",
                "char_request__attachment",
                "char_request__project",
            )
            .prefetch_related("depends_on")
        )
        p = self.request.query_params
        if v := p.get("project"):
            qs = qs.filter(project=v)
        if v := p.get("assignee"):
            qs = qs.filter(assignee=user if v == "me" else v)
        if v := p.get("status"):
            qs = qs.filter(status__in=v.split(","))
        if v := p.get("experiment"):
            qs = qs.filter(experiment=v)
        if v := p.get("campaign"):
            qs = qs.filter(campaign=v)
        if v := p.get("compute_job"):
            qs = qs.filter(compute_job=v)
        return qs

    def _may_write(self, task: Task) -> bool:
        from apps.eln.permissions import is_sealed

        u = self.request.user
        if is_sealed(task.project):
            return False
        return (
            u.pk in (task.assignee_id, task.assigned_by_id)
            or u.is_staff
            or access.is_pi(u, task.project.group)
        )

    def _check_assignee(self, project, assignee):
        from apps.eln.permissions import is_sealed

        if is_sealed(project):
            raise PermissionDenied("This project is signed and archived.")
        user = self.request.user
        if assignee.pk == user.pk:
            if not (access.can_be_given_work(user, project) or user.is_staff):
                raise PermissionDenied("You do not work on this project.")
        elif not access.can_assign(user, assignee, project):
            raise PermissionDenied(f"You cannot give work to {assignee.display_name}.")

    def perform_create(self, serializer):
        d = serializer.validated_data
        assignee = d.get("assignee") or self.request.user
        self._check_assignee(d["project"], assignee)
        kind = d.get("kind")
        if kind is None:
            from . import kinds as K

            kind = K.guess_kind(d["title"], K.kinds_for(d["project"].group, assignee))
        smiles = d.pop("smiles", "")
        open_linked = d.pop("open_linked", True)
        with transaction.atomic():
            task = serializer.save(assignee=assignee, assigned_by=self.request.user, kind=kind)
            if open_linked:
                try:
                    integration.open_linked(task, smiles)
                except integration.AcceptError as e:
                    raise ValidationError({"detail": str(e)}) from e

    def perform_update(self, serializer):
        task = serializer.instance
        if not self._may_write(task):
            raise PermissionDenied("Only the person it is for, who gave it, or the PI.")
        new = serializer.validated_data.get("assignee")
        if new is not None and new.pk != task.assignee_id:
            self._check_assignee(task.project, new)
        serializer.validated_data.pop("smiles", None)
        serializer.validated_data.pop("open_linked", None)
        serializer.save()

    def perform_destroy(self, instance):
        if not self._may_write(instance):
            raise PermissionDenied("Only the person it is for, who gave it, or the PI.")
        if instance.idea_id:
            raise ValidationError({"detail": "This task comes from an idea: cancel it instead."})
        instance.delete()

    @extend_schema(
        request=inline_serializer("TaskDone", {"done": serializers.BooleanField(default=True)}),
        responses=TaskSerializer,
    )
    @action(detail=True, methods=["post"])
    def done(self, request, pk=None):
        """Tick a task off (or {done: false} to reopen it)."""
        task = self.get_object()
        if not self._may_write(task):
            raise PermissionDenied("Only the person it is for, who gave it, or the PI.")
        on = request.data.get("done", True) not in (False, "false", 0, "0")
        task.status = TaskStatus.DONE if on else TaskStatus.OPEN
        task.done_at = timezone.localdate() if on else None
        task.save(update_fields=["status", "done_at", "updated_at"])
        return Response(self.get_serializer(task).data)

    @extend_schema(request=None, responses=TaskSerializer)
    @action(detail=True, methods=["post"])
    def star(self, request, pk=None):
        """Must be done today (★), or not: toggles."""
        task = self.get_object()
        if request.user.pk != task.assignee_id:
            raise PermissionDenied("Only the person it is for stars a task.")
        today = timezone.localdate()
        task.must_today = None if task.must_today == today else today
        task.save(update_fields=["must_today", "updated_at"])
        return Response(self.get_serializer(task).data)

    @extend_schema(request=None, responses=TaskSerializer)
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        task = self.get_object()
        if not self._may_write(task):
            raise PermissionDenied("Only the person it is for, who gave it, or the PI.")
        task.status = TaskStatus.CANCELLED
        task.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(task).data)

    @extend_schema(request=None, responses=ReagentSerializer(many=True))
    @action(detail=True, methods=["get"])
    def reagents(self, request, pk=None):
        """Are the reagents of the task's experiment in stock?"""
        return Response(ReagentSerializer(daywork.reagent_check(self.get_object()), many=True).data)

    @extend_schema(
        request=inline_serializer("DraftOrder", {"component": serializers.UUIDField()}),
        responses=inline_serializer(
            "DraftOrderResult", {"id": serializers.UUIDField(), "number": serializers.CharField()}
        ),
    )
    @action(detail=True, methods=["post"], url_path="draft-order")
    def draft_order(self, request, pk=None):
        """Draft a reagent order for a missing component; it is completed and submitted on the
        Orders page."""
        from apps.orgs.permissions import can_use_inventory

        task = self.get_object()
        if task.experiment is None:
            raise ValidationError({"detail": "This task has no experiment."})
        if not can_use_inventory(request.user, task.experiment.group):
            raise PermissionDenied("You cannot order for this group.")
        try:
            order = daywork.draft_order(task, request.data.get("component"), request.user)
        except Exception as e:  # noqa: BLE001 - unknown component
            raise ValidationError({"component": "Not a reagent of this experiment."}) from e
        return Response({"id": order.pk, "number": order.number}, status=201)

    @extend_schema(
        request=inline_serializer(
            "TaskOpen", {"smiles": serializers.CharField(required=False, allow_blank=True)}
        ),
        responses=TaskSerializer,
    )
    @action(detail=True, methods=["post"], url_path="open")
    def open_linked(self, request, pk=None):
        """Open what the task's kind stands for, if not yet open: a planned experiment in the
        lab book (Synthesis), a screening campaign (Screening), a calculation in the Studio
        (Computation)."""
        task = self.get_object()
        if not self._may_write(task):
            raise PermissionDenied("Only the person it is for, who gave it, or the PI.")
        s = TaskSerializer(data={"smiles": request.data.get("smiles", "")}, partial=True)
        s.is_valid(raise_exception=True)
        try:
            with transaction.atomic():
                opened = integration.open_linked(task, s.validated_data.get("smiles", ""))
        except integration.AcceptError as e:
            raise ValidationError({"detail": str(e)}) from e
        if not opened:
            raise ValidationError(
                {"detail": "Nothing to open: the task's kind opens nothing, or it is open."}
            )
        return Response(self.get_serializer(self.get_queryset().get(pk=task.pk)).data)

    @extend_schema(request=None, responses=TaskSerializer)
    @action(detail=True, methods=["post"])
    def launch(self, request, pk=None):
        """Start the calculation drafted when the idea was accepted (assignee or PI)."""
        task = self.get_object()
        mine = request.user.pk == task.assignee_id
        if not (mine or access.is_pi(request.user, task.project.group)):
            raise PermissionDenied("Only the person the task is for (or the PI) starts it.")
        try:
            integration.launch(task, request.user)
        except integration.LaunchError as e:
            raise ValidationError({"detail": str(e)}) from e
        return Response(self.get_serializer(self.get_queryset().get(pk=task.pk)).data)


@extend_schema(parameters=[OpenApiParameter("group", str)])
class ActivityKindViewSet(viewsets.ModelViewSet):
    """Kinds of work and their usual duration: the group's (the PI changes them) plus your
    own. `guess` tells the kind a title would get."""

    serializer_class = ActivityKindSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def _group(self):
        from apps.orgs.models import ResearchGroup
        from apps.orgs.permissions import contributor_group_ids

        gid = self.request.query_params.get("group") or self.request.data.get("group")
        ids = contributor_group_ids(self.request.user)
        if not gid:
            gid = next(iter(ids), None)
        if gid is None or (str(gid) not in {str(i) for i in ids}):
            raise ValidationError({"group": "Choose one of your groups."})
        return get_object_or_404(ResearchGroup, pk=gid)

    def get_queryset(self):
        from . import kinds as K

        if self.action == "list":
            ids = [k.pk for k in K.kinds_for(self._group(), self.request.user)]
            return ActivityKind.objects.filter(pk__in=ids).order_by("position", "name")
        from apps.orgs.permissions import contributor_group_ids

        return ActivityKind.objects.filter(
            Q(user=self.request.user)
            | Q(group__in=contributor_group_ids(self.request.user), user__isnull=True)
        )

    def _check(self, kind: ActivityKind):
        if kind.user_id == self.request.user.pk:
            return
        if kind.user_id is None and access.is_pi(self.request.user, kind.group):
            return
        raise PermissionDenied("The group's kinds are changed by the PI; add your own instead.")

    def perform_create(self, serializer):
        group = self._group()
        personal = not (
            self.request.data.get("for_group") in (True, "true")
            and access.is_pi(self.request.user, group)
        )
        serializer.save(group=group, user=self.request.user if personal else None)

    def perform_update(self, serializer):
        self._check(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance)
        instance.delete()

    @extend_schema(
        parameters=[OpenApiParameter("title", str), OpenApiParameter("group", str)],
        responses=ActivityKindSerializer,
    )
    @action(detail=False, methods=["get"])
    def guess(self, request):
        from . import kinds as K

        k = K.guess_kind(
            request.query_params.get("title", ""), K.kinds_for(self._group(), request.user)
        )
        return Response(self.get_serializer(k).data)


class WorkProfileView(generics.RetrieveUpdateAPIView):
    """Your working day: how many hours, from when."""

    serializer_class = WorkProfileSerializer
    permission_classes = [permissions.IsAuthenticated]
    http_method_names = ["get", "put", "patch", "head", "options"]

    def get_object(self):
        return daywork.profile_for(self.request.user)


class FixedBlockViewSet(viewsets.ModelViewSet):
    """Meetings and seminars at a fixed time: yours, and your groups' (set by the PI)."""

    serializer_class = FixedBlockSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        u = self.request.user
        groups = u.memberships.values_list("group_id", flat=True)
        return FixedBlock.objects.filter(Q(user=u) | Q(group__in=groups, user__isnull=True))

    def perform_create(self, serializer):
        group = serializer.validated_data.get("group")
        if group is not None:
            if not access.is_pi(self.request.user, group):
                raise PermissionDenied("Only the PI adds meetings for the whole group.")
            serializer.save(user=None)
        else:
            serializer.save(user=self.request.user)

    def _check(self, b):
        if b.user_id == self.request.user.pk:
            return
        if b.user_id is None and b.group_id and access.is_pi(self.request.user, b.group):
            return
        raise PermissionDenied("Not yours to change.")

    def perform_update(self, serializer):
        self._check(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance)
        instance.delete()


def _plan_payload(plan, request):
    from .models import DayPlan  # noqa: F401 - for clarity of what plan is

    tasks = {
        str(t.pk): t
        for t in Task.objects.filter(assignee=plan.user)
        .select_related(
            "project__group",
            "assignee",
            "kind",
            "experiment",
            "compute_job",
            "idea",
            "char_request",
        )
        .prefetch_related("depends_on")
    }
    items = []
    for it in plan.items:
        t = tasks.get(it["task"])
        if t is None or t.status == TaskStatus.CANCELLED:
            continue
        items.append(
            {
                "task": t,
                "start": it["start"],
                "end": it["end"],
                "run_end": it["run_end"],
                "pinned": bool(it.get("pinned")),
                "overnight": bool(it.get("overnight")),
                "done": t.status == TaskStatus.DONE,
            }
        )
    in_plan = {it["task"] for it in plan.items}
    open_ = [t for t in tasks.values() if t.status in (TaskStatus.OPEN, TaskStatus.BLOCKED)]
    done_ids = {str(t.pk) for t in tasks.values() if t.status == TaskStatus.DONE}
    waiting = [
        t
        for t in open_
        if str(t.pk) not in in_plan and any(str(d.pk) not in done_ids for d in t.depends_on.all())
    ]
    unplaced = [tasks[i] for i in plan.unplaced if i in tasks and tasks[i] in open_]
    others = [
        t for t in open_ if str(t.pk) not in in_plan and t not in waiting and t not in unplaced
    ]
    others.sort(key=lambda t: (t.due is None, t.due or plan.date, t.priority, t.created_at))
    blocks = [
        {
            "title": b.title,
            "kind": b.kind,
            "start": daywork._minutes(b.start),
            "end": daywork._minutes(b.end),
        }
        for b in daywork.blocks_for(plan.user, plan.date)
    ]
    planned = sum(i["end"] - i["start"] for i in items) / 60
    return {
        "date": plan.date,
        "day_start": plan.day_start,
        "day_end": plan.day_end,
        "items": items,
        "blocks": blocks,
        "unplaced": unplaced,
        "waiting": waiting,
        "others": others,
        "excluded": plan.excluded,
        "planned_hours": round(planned, 2),
        "made_at": plan.made_at,
    }


class TodayViewSet(viewsets.ViewSet):
    """Your Daily work: the plan of a day (built the first time you ask), re-planned on
    request; tasks can be pinned, taken out, or put back."""

    permission_classes = [permissions.IsAuthenticated]

    def _day(self, request):
        from datetime import date as _date

        v = request.query_params.get("date") or request.data.get("date")
        try:
            return _date.fromisoformat(v) if v else timezone.localdate()
        except ValueError as e:
            raise ValidationError({"date": "YYYY-MM-DD"}) from e

    def _respond(self, request, plan):
        payload = _plan_payload(plan, request)
        return Response(DayPlanSerializer(payload, context={"request": request}).data)

    @extend_schema(parameters=[OpenApiParameter("date", str)], responses=DayPlanSerializer)
    def list(self, request):
        plan = daywork.get_or_build(request.user, self._day(request), now=timezone.now())
        return self._respond(request, plan)

    @extend_schema(
        request=inline_serializer("Replan", {"date": serializers.DateField(required=False)}),
        responses=DayPlanSerializer,
    )
    @action(detail=False, methods=["post"])
    def replan(self, request):
        day = self._day(request)
        keep = DayPlan.objects.filter(user=request.user, date=day).first()
        plan = daywork.build(request.user, day, now=timezone.now(), keep=keep)
        return self._respond(request, plan)

    def _plan_and_task(self, request):
        day = self._day(request)
        plan = daywork.get_or_build(request.user, day, now=timezone.now())
        tid = str(request.data.get("task", ""))
        if not Task.objects.filter(pk=tid or None, assignee=request.user).exists():
            raise ValidationError({"task": "Not one of your tasks."})
        return plan, tid

    @extend_schema(
        request=inline_serializer(
            "PlanPin",
            {
                "task": serializers.UUIDField(),
                "pinned": serializers.BooleanField(default=True),
                "start": serializers.IntegerField(required=False),
                "date": serializers.DateField(required=False),
            },
        ),
        responses=DayPlanSerializer,
    )
    @action(detail=False, methods=["post"])
    def pin(self, request):
        """Keep a task where it is (or at `start`, minutes from midnight) when re-planning."""
        plan, tid = self._plan_and_task(request)
        on = request.data.get("pinned", True) not in (False, "false", 0, "0")
        start = request.data.get("start")
        daywork.set_pin(plan, tid, on, int(start) if start not in (None, "") else None)
        return self._respond(request, plan)

    @extend_schema(
        request=inline_serializer(
            "PlanExclude",
            {
                "task": serializers.UUIDField(),
                "out": serializers.BooleanField(default=True),
                "date": serializers.DateField(required=False),
            },
        ),
        responses=DayPlanSerializer,
    )
    @action(detail=False, methods=["post"])
    def exclude(self, request):
        """Take a task out of this day ({out: false} puts it back; re-plan to place it)."""
        plan, tid = self._plan_and_task(request)
        out = request.data.get("out", True) not in (False, "false", 0, "0")
        daywork.exclude(plan, tid, out)
        if not out:
            plan = daywork.build(request.user, plan.date, now=timezone.now(), keep=plan)
        return self._respond(request, plan)


@extend_schema(
    parameters=[
        OpenApiParameter("project", str),
        OpenApiParameter("assignee", str, description="A user id, or 'me'"),
        OpenApiParameter("status", str),
    ]
)
class CharRequestViewSet(viewsets.ReadOnlyModelViewSet):
    """Characterisation requests (the full queue comes in phase 5). A request closes itself
    when a matching file lands on its experiment; an uncertain match waits for `confirm`."""

    serializer_class = CharRequestSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_queryset(self):
        user = self.request.user
        qs = CharacterisationRequest.objects.filter(
            project__in=readable_projects(Project.objects.all(), user)
        ).select_related("project", "assignee", "experiment", "attachment")
        p = self.request.query_params
        if v := p.get("project"):
            qs = qs.filter(project=v)
        if v := p.get("assignee"):
            qs = qs.filter(assignee=user if v == "me" else v)
        if v := p.get("status"):
            qs = qs.filter(status__in=v.split(","))
        return qs

    @extend_schema(request=CharRequestCreateSerializer, responses=CharRequestSerializer(many=True))
    @action(detail=False, methods=["post"], url_path="ask")
    def ask(self, request):
        """Ask for techniques on a compound of the register: one request (and one task for
        whoever measures) per technique."""
        s = CharRequestCreateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        pc = d["project_compound"]
        _project_for_write(request.user, pc.project)
        assignee = get_object_or_404(User, pk=d["assignee"]) if d.get("assignee") else request.user
        if assignee.pk != request.user.pk and not access.can_assign(
            request.user, assignee, pc.project
        ):
            raise PermissionDenied(f"You cannot give work to {assignee.display_name}.")
        made = integration.request_characterisation(
            pc, d["techniques"], assignee, request.user, d.get("notes", "")
        )
        return Response(self.get_serializer(made, many=True).data, status=201)

    def _mine_or_pi(self, req):
        u = self.request.user
        if not (
            u.pk in (req.assignee_id, req.requested_by_id) or access.is_pi(u, req.project.group)
        ):
            raise PermissionDenied("Only the assignee, the requester or the PI.")

    @extend_schema(request=None, responses=CharRequestSerializer)
    @action(detail=True, methods=["post"])
    def start(self, request, pk=None):
        req = self.get_object()
        self._mine_or_pi(req)
        if req.status == CharRequestStatus.OPEN:
            req.status = CharRequestStatus.IN_PROGRESS
            req.save(update_fields=["status", "updated_at"])
        return Response(self.get_serializer(req).data)

    @extend_schema(request=None, responses=CharRequestSerializer)
    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        req = self.get_object()
        self._mine_or_pi(req)
        integration.cancel_request(req)
        return Response(self.get_serializer(req).data)

    @extend_schema(request=None, responses=CharRequestSerializer)
    @action(detail=True, methods=["post"])
    def confirm(self, request, pk=None):
        """The file received (or the work done by hand) is the one requested: close it."""
        req = self.get_object()
        allowed = request.user.pk in (req.assignee_id, req.requested_by_id) or access.is_pi(
            request.user, req.project.group
        )
        if not allowed:
            raise PermissionDenied("Only the assignee, the requester or the PI closes a request.")
        if req.status in (CharRequestStatus.DONE, CharRequestStatus.CANCELLED):
            raise ValidationError({"detail": "This request is already closed."})
        integration.close_request(req)
        return Response(self.get_serializer(self.get_queryset().get(pk=req.pk)).data)


def _project_for_write(user, project):
    from apps.eln.permissions import can_work_on_project

    if not can_work_on_project(user, project):
        raise PermissionDenied("You do not work on this project.")


@extend_schema(
    parameters=[
        OpenApiParameter("project", str),
        OpenApiParameter("q", str, description="Name, number or formula"),
        OpenApiParameter("substructure", str, description="SMILES or SMARTS"),
        OpenApiParameter("role", str, description="One role, or several separated by commas"),
        OpenApiParameter("scope_set", str, description="A scope set id, or 'none'"),
        OpenApiParameter("data", str, description="complete or incomplete (journal checklist)"),
        OpenApiParameter("is_new", bool),
    ]
)
class ProjectCompoundViewSet(
    mixins.CreateModelMixin,
    mixins.ListModelMixin,
    mixins.RetrieveModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """The project's compound register: numbers for the paper, roles, the journal checklist
    of each compound. `sync` adds the products of the project's experiments."""

    serializer_class = ProjectCompoundSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        qs = (
            ProjectCompound.objects.filter(
                project__in=readable_projects(Project.objects.all(), self.request.user)
            )
            .select_related("compound", "procedure", "primary", "project__organizer")
            .prefetch_related("components__experiment", "char_requests")
        )
        p = self.request.query_params
        if v := p.get("project"):
            qs = qs.filter(project=v)
        if v := p.get("role"):
            qs = qs.filter(role__in=v.split(","))
        if v := p.get("scope_set"):
            qs = qs.filter(scope_sets__isnull=True) if v == "none" else qs.filter(scope_sets=v)
        if (v := p.get("is_new")) in ("true", "false", "1", "0"):
            qs = qs.filter(is_new=v in ("true", "1"))
        qs = qs.prefetch_related("scope_sets")
        if q := p.get("q"):
            qs = qs.filter(
                Q(name__icontains=q)
                | Q(compound__name__icontains=q)
                | Q(number__iexact=q)
                | Q(compound__formula__iexact=q.replace(" ", ""))
            )
        if sub := p.get("substructure"):
            from apps.chemistry.rdkit_utils import has_substructure, query_mol

            try:
                query = query_mol(sub)
            except Exception as e:  # noqa: BLE001
                raise ValidationError({"substructure": "Cannot read this structure."}) from e
            keep = [
                pc.pk
                for pc in qs
                if pc.compound.smiles and has_substructure(pc.compound.smiles, query)
            ]
            qs = qs.filter(pk__in=keep)
        if (v := p.get("data")) in ("complete", "incomplete"):
            project = Project.objects.filter(pk=p.get("project")).first()
            rules = compounds.rules_for(project)[0] if project else None
            keep = [
                pc.pk
                for pc in qs
                if compounds.check(pc, rules or compounds.rules_for(pc.project)[0])["ok"]
                == (v == "complete")
            ]
            qs = qs.filter(pk__in=keep)
        return qs.distinct()

    @extend_schema(request=ProjectCompoundCreateSerializer, responses=ProjectCompoundSerializer)
    def create(self, request, *args, **kwargs):
        """Add a compound drawn or typed by hand. Its number is the next free one unless given;
        numbers stay editable."""
        s = ProjectCompoundCreateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        project = d["project"]
        if not can_read_project(request.user, project):
            raise ValidationError({"project": "You cannot see this project."})
        _project_for_write(request.user, project)
        try:
            compound = compounds.compound_from_structure(d["molfile"] or d["smiles"], d["name"])
        except ValueError as e:
            raise ValidationError({"smiles": str(e)}) from e
        if ProjectCompound.objects.filter(project=project, compound=compound).exists():
            raise ValidationError({"detail": "This compound is already in the project."})
        pc = ProjectCompound.objects.create(
            project=project,
            compound=compound,
            number=d["number"].strip() or str(compounds._next_number(project)),
            sort_key=compounds.next_sort_key(project),
            role=d["role"],
            name=d["name"],
            is_new=d["is_new"],
            molfile=d["molfile"],
            enantioenriched="@" in (compound.smiles or ""),
        )
        pc.scope_sets.set(d.get("scope_sets") or [])
        pc = self.get_queryset().get(pk=pc.pk)
        return Response(self.get_serializer(pc).data, status=201)

    def get_serializer_context(self):
        ctx = super().get_serializer_context()
        pid = self.request.query_params.get("project")
        if pid:
            project = Project.objects.filter(pk=pid).first()
            if project:
                ctx["rules"] = compounds.rules_for(project)[0]
        elif self.kwargs.get("pk"):
            pc = (
                ProjectCompound.objects.filter(pk=self.kwargs["pk"])
                .select_related("project")
                .first()
            )
            if pc:
                ctx["rules"] = compounds.rules_for(pc.project)[0]
        return ctx

    def perform_update(self, serializer):
        _project_for_write(self.request.user, serializer.instance.project)
        serializer.save()

    def perform_destroy(self, instance):
        _project_for_write(self.request.user, instance.project)
        instance.delete()

    @extend_schema(
        request=inline_serializer("CompoundSync", {"project": serializers.UUIDField()}),
        responses=inline_serializer(
            "CompoundSyncResult",
            {"added": serializers.IntegerField(), "linked": serializers.IntegerField()},
        ),
    )
    @action(detail=False, methods=["post"])
    def sync(self, request):
        project = get_object_or_404(
            readable_projects(Project.objects.all(), request.user), pk=request.data.get("project")
        )
        _project_for_write(request.user, project)
        return Response(compounds.sync(project))

    @extend_schema(
        request=inline_serializer(
            "CompoundReorder",
            {
                "project": serializers.UUIDField(),
                "ids": serializers.ListField(child=serializers.UUIDField()),
                "renumber": serializers.BooleanField(default=False),
            },
        ),
        responses=ProjectCompoundSerializer(many=True),
    )
    @action(detail=False, methods=["post"])
    def reorder(self, request):
        """Put the compounds in this order (drag and drop); `renumber` numbers them 1, 2, 3…"""
        project = get_object_or_404(
            readable_projects(Project.objects.all(), request.user), pk=request.data.get("project")
        )
        _project_for_write(request.user, project)
        compounds.reorder(
            project, request.data.get("ids") or [], bool(request.data.get("renumber"))
        )
        qs = self.get_queryset().filter(project=project)
        ctx = {**self.get_serializer_context(), "rules": compounds.rules_for(project)[0]}
        return Response(ProjectCompoundSerializer(qs, many=True, context=ctx).data)


@extend_schema(parameters=[OpenApiParameter("project", str)])
class GeneralProcedureViewSet(viewsets.ModelViewSet):
    """General procedures of the SI (GP A, GP B…), each written from one experiment."""

    serializer_class = GeneralProcedureSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        qs = GeneralProcedure.objects.filter(
            project__in=readable_projects(Project.objects.all(), self.request.user)
        ).select_related("experiment")
        if v := self.request.query_params.get("project"):
            qs = qs.filter(project=v)
        return qs

    def perform_create(self, serializer):
        _project_for_write(self.request.user, serializer.validated_data["project"])
        serializer.save()

    def perform_update(self, serializer):
        _project_for_write(self.request.user, serializer.instance.project)
        serializer.save()

    def perform_destroy(self, instance):
        _project_for_write(self.request.user, instance.project)
        instance.delete()


class JournalProfileViewSet(viewsets.ModelViewSet):
    """What journals ask for. The built-in profiles are read-only; a PI may add the group's
    own (for example a stricter in-house rule)."""

    serializer_class = JournalProfileSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        groups = self.request.user.memberships.values_list("group_id", flat=True)
        return JournalProfile.objects.filter(Q(group__isnull=True) | Q(group__in=groups))

    def perform_create(self, serializer):
        from apps.orgs.models import ResearchGroup

        group = get_object_or_404(ResearchGroup, pk=self.request.data.get("group"))
        if not access.is_pi(self.request.user, group):
            raise PermissionDenied("Only a PI adds a profile for the group.")
        serializer.save(group=group)

    def _check(self, jp):
        if jp.group_id is None or not access.is_pi(self.request.user, jp.group):
            raise PermissionDenied("Built-in profiles cannot be changed; copy one instead.")

    def perform_update(self, serializer):
        self._check(serializer.instance)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance)
        instance.delete()


class ProjectScopedViewSet(viewsets.ModelViewSet):
    """Records of a project: whoever sees the project reads them, people who work on it
    write them (`manage_only`: only the PI)."""

    model = None
    manage_only = False
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        qs = self.model.objects.filter(
            project__in=readable_projects(Project.objects.all(), self.request.user)
        )
        if v := self.request.query_params.get("project"):
            qs = qs.filter(project=v)
        return qs

    def _check(self, project):
        if self.manage_only:
            if not can_manage_project(self.request.user, project):
                raise PermissionDenied("Only the group's PI changes this.")
        else:
            _project_for_write(self.request.user, project)

    def perform_create(self, serializer):
        self._check(serializer.validated_data["project"])
        serializer.save()

    def perform_update(self, serializer):
        self._check(serializer.instance.project)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.project)
        instance.delete()


@extend_schema(parameters=[OpenApiParameter("project", str)])
class RouteNodeViewSet(ProjectScopedViewSet):
    """The synthetic route as a retrosynthetic tree; counts toward the percentage."""

    model = RouteNode
    serializer_class = RouteNodeSerializer


@extend_schema(parameters=[OpenApiParameter("project", str)])
class ScopeEntryViewSet(ProjectScopedViewSet):
    """The substrate-scope table. An empty cell becomes a task or an idea in one click."""

    model = ScopeEntry
    serializer_class = ScopeEntrySerializer

    @extend_schema(
        request=inline_serializer(
            "ScopeToWork",
            {
                "as": serializers.ChoiceField(choices=["task", "idea"]),
                "assignee": serializers.UUIDField(required=False),
            },
        ),
        responses=ScopeEntrySerializer,
    )
    @action(detail=True, methods=["post"])
    def work(self, request, pk=None):
        cell = self.get_object()
        _project_for_write(request.user, cell.project)
        as_ = request.data.get("as", "task")
        title = f"Scope: {cell.label}" + (
            f" ({cell.substrate_smiles})" if cell.substrate_smiles else ""
        )
        if as_ == "idea":
            idea = Idea.objects.create(
                project=cell.project,
                author=request.user,
                kind="synthesis",
                title=title[:200],
                smiles=cell.product_smiles or cell.substrate_smiles,
            )
            cell.idea = idea
        else:
            assignee = (
                get_object_or_404(User, pk=request.data["assignee"])
                if request.data.get("assignee")
                else request.user
            )
            if assignee.pk != request.user.pk and not access.can_assign(
                request.user, assignee, cell.project
            ):
                raise PermissionDenied(f"You cannot give work to {assignee.display_name}.")
            from . import kinds as K

            kind = K.kind_named(K.kinds_for(cell.project.group, assignee), "Synthesis")
            cell.task = Task.objects.create(
                project=cell.project,
                title=title[:200],
                assignee=assignee,
                assigned_by=request.user,
                kind=kind,
                experiment=cell.experiment,
            )
            cell.status = "running" if cell.status == "planned" else cell.status
        cell.save()
        return Response(self.get_serializer(cell).data)


@extend_schema(parameters=[OpenApiParameter("project", str)])
class PaperViewSet(ProjectScopedViewSet):
    """Literature of the project, read / to read / key. With external lookups on
    (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS), a DOI fills in title, authors, journal and year from
    Crossref; otherwise DOIs are links."""

    model = Paper
    serializer_class = PaperSerializer

    def _filled(self, serializer) -> dict:
        from . import doi

        keys = ("doi", "url", "title", "authors", "journal", "year")
        old = serializer.instance
        data = {k: getattr(old, k) for k in keys} if old else {}
        data.update(serializer.validated_data)
        return doi.fill(data)

    def perform_create(self, serializer):
        self._check(serializer.validated_data["project"])
        serializer.save(added_by=self.request.user, **self._filled(serializer))

    def perform_update(self, serializer):
        self._check(serializer.instance.project)
        changed = {"doi", "url"} & set(serializer.validated_data)
        serializer.save(**(self._filled(serializer) if changed else {}))

    @extend_schema(request=None, responses=PaperSerializer)
    @action(detail=True, methods=["post"])
    def refresh(self, request, pk=None):
        """Fill in the details again from the DOI or the link (after lookups were turned on,
        or when the first try failed). Nothing already written is replaced."""
        from . import doi

        paper = self.get_object()
        self._check(paper.project)
        if not doi.enabled():
            off = "Looking papers up is off on this server (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS)."
            return Response({"detail": off}, status=503)
        keys = ("doi", "url", "title", "authors", "journal", "year")
        extra = doi.fill({k: getattr(paper, k) for k in keys})
        if not extra:
            raise ValidationError({"detail": "Nothing found for this DOI or link."})
        for k, v in extra.items():
            setattr(paper, k, v)
        paper.save()
        return Response(self.get_serializer(paper).data)

    @extend_schema(
        parameters=[OpenApiParameter("doi", str, required=True)],
        responses=DoiLookupSerializer,
    )
    @action(detail=False, methods=["get"], url_path="lookup")
    def lookup(self, request):
        """Title, authors, journal and year of a DOI, from Crossref (only the DOI is sent).
        503 when external lookups are off on this server, 404 when the DOI is unknown."""
        import re

        from . import doi

        value = re.sub(
            r"^(https?://(dx\.)?doi\.org/|doi:\s*)",
            "",
            request.query_params.get("doi", "").strip(),
            flags=re.I,
        )
        if not re.match(DOI_RE, value):
            raise ValidationError({"doi": "Not a DOI."})
        try:
            return Response(DoiLookupSerializer(doi.lookup(value)).data)
        except doi.LookupDisabled:
            off = "Looking up DOIs is off on this server (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS)."
            return Response({"detail": off}, status=503)
        except doi.NotFound:
            return Response({"detail": "Crossref does not know this DOI."}, status=404)
        except Exception:  # noqa: BLE001 - offline or Crossref down
            return Response({"detail": "Crossref cannot be reached now."}, status=502)


@extend_schema(parameters=[OpenApiParameter("project", str)])
class ScopeSetViewSet(ProjectScopedViewSet):
    """Named sets of compounds shown together as a scope; a project may have several."""

    model = ScopeSet
    serializer_class = ScopeSetSerializer

    def get_queryset(self):
        return super().get_queryset().annotate(compound_count=Count("compounds"))


@extend_schema(parameters=[OpenApiParameter("project", str)])
class MilestoneViewSet(ProjectScopedViewSet):
    """Milestones (the PI sets them); a manuscript milestone shows how ready the SI data are."""

    model = Milestone
    serializer_class = MilestoneSerializer
    manage_only = True


@extend_schema(parameters=[OpenApiParameter("project", str)])
class ExternalSampleViewSet(ProjectScopedViewSet):
    """Samples sent to collaborators, with a reminder date (in the daily digest)."""

    model = ExternalSample
    serializer_class = ExternalSampleSerializer

    def perform_create(self, serializer):
        self._check(serializer.validated_data["project"])
        serializer.save(sent_by=self.request.user)


class CollaboratorViewSet(viewsets.ModelViewSet):
    """People outside the group (Lab Organizer's collaborators)."""

    serializer_class = CollaboratorSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        from apps.orgs.permissions import contributor_group_ids

        return Collaborator.objects.filter(group__in=contributor_group_ids(self.request.user))

    def _check(self, group):
        from apps.orgs.permissions import can_read_research

        if not can_read_research(self.request.user, group):
            raise PermissionDenied("PIs, PostDocs and PhDs keep the list of collaborators.")

    def perform_create(self, serializer):
        self._check(serializer.validated_data["group"])
        serializer.save()

    def perform_update(self, serializer):
        self._check(serializer.instance.group)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.group)
        instance.delete()


@extend_schema(parameters=[OpenApiParameter("experiment", str)])
class ApprovalViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """A supervisor (or the PI) approves a supervised student's procedure."""

    serializer_class = ApprovalSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        from apps.eln.models import Experiment
        from apps.eln.permissions import readable_experiments

        qs = ProcedureApproval.objects.filter(
            experiment__in=readable_experiments(Experiment.objects.all(), self.request.user)
        ).select_related("approved_by")
        if v := self.request.query_params.get("experiment"):
            qs = qs.filter(experiment=v)
        return qs

    def perform_create(self, serializer):
        exp = serializer.validated_data["experiment"]
        if not access.can_approve(self.request.user, exp):
            raise PermissionDenied("Only the student's supervisor or the PI approves.")
        approval = serializer.save(approved_by=self.request.user)
        from apps.notifications.services import notify

        notify(
            exp.owner,
            "approval",
            f"{exp.code} approved: you can start",
            approval.note or exp.title,
            f"/eln/{exp.id}",
        )

    def perform_destroy(self, instance):
        if not access.can_approve(self.request.user, instance.experiment):
            raise PermissionDenied("Only the student's supervisor or the PI.")
        instance.delete()

    @extend_schema(
        responses=inline_serializer(
            "PendingApproval",
            {
                "id": serializers.UUIDField(),
                "code": serializers.CharField(),
                "title": serializers.CharField(),
                "owner": serializers.CharField(),
                "project": serializers.UUIDField(),
                "project_name": serializers.CharField(),
            },
            many=True,
        )
    )
    @action(detail=False, methods=["get"])
    def pending(self, request):
        """Planned experiments of supervised students waiting for my approval."""
        from apps.eln.models import Experiment

        from .models import ProjectMember

        u = request.user
        pairs = ProjectMember.objects.filter(supervisor__isnull=False).select_related("project")
        if not u.is_staff:
            from apps.orgs.permissions import pi_group_ids

            pairs = pairs.filter(Q(supervisor=u) | Q(project__group__in=pi_group_ids(u)))
        out = []
        for m in pairs:
            for e in Experiment.objects.filter(
                project=m.project, owner=m.user, status="draft", approval__isnull=True
            ).select_related("owner"):
                out.append(
                    {
                        "id": e.pk,
                        "code": e.code,
                        "title": e.title,
                        "owner": e.owner.display_name,
                        "project": m.project_id,
                        "project_name": m.project.name,
                    }
                )
        return Response(out)


@extend_schema(parameters=[OpenApiParameter("group", str)])
class TrainingViewSet(viewsets.ModelViewSet):
    """The group's training and safety checklist (the PI keeps it); `mine` is where I stand,
    `done` ticks an item (a supervisor or the PI signs it off for someone else)."""

    serializer_class = TrainingItemSerializer
    permission_classes = [permissions.IsAuthenticated]
    pagination_class = None

    def get_queryset(self):
        groups = self.request.user.memberships.values_list("group_id", flat=True)
        qs = TrainingItem.objects.filter(group__in=groups)
        if v := self.request.query_params.get("group"):
            qs = qs.filter(group=v)
        return qs

    def _check(self, group):
        if not access.is_pi(self.request.user, group):
            raise PermissionDenied("Only the PI changes the checklist.")

    def perform_create(self, serializer):
        self._check(serializer.validated_data["group"])
        serializer.save()

    def perform_update(self, serializer):
        self._check(serializer.instance.group)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.group)
        instance.delete()

    @extend_schema(
        parameters=[OpenApiParameter("user", str)], responses=TrainingStatusSerializer(many=True)
    )
    @action(detail=False, methods=["get"])
    def mine(self, request):
        user = request.user
        if uid := request.query_params.get("user"):
            user = get_object_or_404(User, pk=uid)
        records = {
            r.item_id: r
            for r in TrainingRecord.objects.filter(user=user).select_related("signed_off_by")
        }
        out = []
        for it in self.get_queryset():
            role = user.memberships.filter(group=it.group).values_list("role", flat=True).first()
            if role is None or role not in (it.required_for or ["student"]):
                continue
            r = records.get(it.pk)
            out.append(
                {
                    "item": it,
                    "done_on": r.done_on if r else None,
                    "signed_off_by": r.signed_off_by.display_name if r and r.signed_off_by else "",
                }
            )
        return Response(TrainingStatusSerializer(out, many=True).data)

    @extend_schema(
        request=inline_serializer(
            "TrainingDone",
            {
                "user": serializers.UUIDField(required=False),
                "done": serializers.BooleanField(default=True),
            },
        ),
        responses=None,
    )
    @action(detail=True, methods=["post"])
    def done(self, request, pk=None):
        from apps.projects.models import ProjectMember

        item = self.get_object()
        target = (
            get_object_or_404(User, pk=request.data.get("user"))
            if request.data.get("user")
            else request.user
        )
        signer = None
        if target.pk != request.user.pk:
            supervises = ProjectMember.objects.filter(user=target, supervisor=request.user).exists()
            if not (supervises or access.is_pi(request.user, item.group)):
                raise PermissionDenied("Only their supervisor or the PI signs off someone else.")
            signer = request.user
        if request.data.get("done", True) in (False, "false", 0, "0"):
            TrainingRecord.objects.filter(item=item, user=target).delete()
        else:
            TrainingRecord.objects.update_or_create(
                item=item,
                user=target,
                defaults={"done_on": timezone.localdate(), "signed_off_by": signer},
            )
        return Response(status=204)


class LabOrganizerImportView(generics.GenericAPIView):
    """Import a Lab Organizer data.json (multipart: file, group, user (default: you), dry_run).
    A PI imports for anyone in the group; others only for themselves."""

    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]

    @extend_schema(
        request={
            "multipart/form-data": inline_serializer(
                "LabOrganizerImport",
                {
                    "file": serializers.FileField(),
                    "group": serializers.UUIDField(),
                    "user": serializers.UUIDField(required=False),
                    "dry_run": serializers.BooleanField(default=False),
                },
            )
        },
        responses=inline_serializer(
            "LabOrganizerReport",
            {
                "created": serializers.DictField(child=serializers.IntegerField()),
                "skipped": serializers.DictField(child=serializers.IntegerField()),
                "warnings": serializers.ListField(child=serializers.CharField()),
            },
        ),
    )
    def post(self, request):
        import json

        from apps.orgs.models import ResearchGroup
        from apps.orgs.permissions import can_contribute

        from . import importer

        group = get_object_or_404(ResearchGroup, pk=request.data.get("group"))
        user = request.user
        if uid := request.data.get("user"):
            user = get_object_or_404(User, pk=uid)
        if user.pk != request.user.pk and not access.is_pi(request.user, group):
            raise PermissionDenied("Only the PI imports for someone else.")
        if not can_contribute(user, group):
            raise ValidationError({"user": "Not a researcher of this group."})
        f = request.FILES.get("file")
        if f is None or f.size > 20 * 1024 * 1024:
            raise ValidationError({"file": "Lab Organizer's data.json (up to 20 MB)."})
        try:
            data = json.loads(f.read().decode("utf-8"))
            dry = request.data.get("dry_run") in (True, "true", "1", 1)
            if not access.is_pi(request.user, group):
                names = {(d.get("name") or "").strip() for _, d in importer._rows(data, "projects")}
                missing = names - set(
                    Project.objects.filter(group=group, name__in=names).values_list(
                        "name", flat=True
                    )
                )
                if missing:
                    raise ValidationError(
                        {
                            "detail": "Only the PI creates projects; ask them to "
                            f"import or create: {', '.join(sorted(missing))}."
                        }
                    )
            report = importer.run(data, group=group, user=user, dry_run=dry)
        except (ValueError, importer.ImportProblem) as e:
            raise ValidationError({"detail": str(e)}) from e
        return Response(report)


@extend_schema(parameters=[OpenApiParameter("project", str)])
class SubmissionRoundViewSet(ProjectScopedViewSet):
    """The submission (round 0) and the rounds of revision, each with its documents. A new
    round takes the next number."""

    model = SubmissionRound
    serializer_class = SubmissionRoundSerializer

    def get_queryset(self):
        return super().get_queryset().prefetch_related("documents__uploaded_by")

    def list(self, request, *args, **kwargs):
        project = request.query_params.get("project")
        if project:
            p = get_object_or_404(
                readable_projects(Project.objects.all(), request.user), pk=project
            )
            SubmissionRound.objects.get_or_create(project=p, number=0)
        return super().list(request, *args, **kwargs)

    def perform_create(self, serializer):
        from django.db.models import Max

        project = serializer.validated_data["project"]
        self._check(project)
        last = SubmissionRound.objects.filter(project=project).aggregate(m=Max("number"))["m"]
        serializer.save(number=0 if last is None else last + 1)

    def perform_destroy(self, instance):
        self._check(instance.project)
        if instance.number == 0:
            raise ValidationError({"detail": "The submission itself is not deleted."})
        if instance.documents.exists():
            raise ValidationError({"detail": "Remove its documents first."})
        if SubmissionRound.objects.filter(
            project=instance.project, number__gt=instance.number
        ).exists():
            raise ValidationError({"detail": "Only the last round is deleted."})
        instance.delete()


class SubmissionDocumentViewSet(
    mixins.CreateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """Documents of a submission round: main text, SI, cover letter, reviewers' comments,
    response, others. Everyone who sees the project downloads them; people who work on it
    upload and remove them."""

    serializer_class = SubmissionDocumentSerializer
    permission_classes = [permissions.IsAuthenticated]
    parser_classes = [MultiPartParser, FormParser]
    MAX_SIZE = 200 * 1024 * 1024

    def get_queryset(self):
        return SubmissionDocument.objects.filter(
            round__project__in=readable_projects(Project.objects.all(), self.request.user)
        ).select_related("round__project")

    def perform_create(self, serializer):
        rnd = serializer.validated_data["round"]
        if not can_read_project(self.request.user, rnd.project):
            raise ValidationError({"round": "Not a round of a project you see."})
        _project_for_write(self.request.user, rnd.project)
        f = serializer.validated_data["file"]
        if f.size > self.MAX_SIZE:
            raise ValidationError({"file": "Files up to 200 MB."})
        serializer.save(uploaded_by=self.request.user, name=f.name[:255], size=f.size)

    def perform_destroy(self, instance):
        _project_for_write(self.request.user, instance.round.project)
        instance.file.delete(save=False)
        instance.delete()

    @extend_schema(request=None, responses={(200, "application/octet-stream"): bytes})
    @action(detail=True, methods=["get"])
    def download(self, request, pk=None):
        from django.http import FileResponse

        doc = self.get_object()
        return FileResponse(doc.file.open("rb"), as_attachment=True, filename=doc.name)
