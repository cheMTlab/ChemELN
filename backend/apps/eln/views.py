import re

from django.db import transaction
from django.db.models import Count, F, Max, Q
from django.shortcuts import get_object_or_404
from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers, viewsets
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response

from apps.inventory import booking
from apps.inventory.serializers import ContainerSerializer
from apps.locations.models import Location
from apps.orgs.permissions import (
    GroupScopedPermission,
    contributor_group_ids,
    inventory_group_ids,
    is_pi,
    pi_group_ids,
)

from . import cloning, labbook, rocrate, rows, safety, scheme, services
from .models import (
    Attachment,
    Comment,
    ComponentRole,
    Experiment,
    ExperimentStatus,
    ExperimentTemplate,
    Notebook,
    Project,
    ReactionComponent,
    SynthesisCode,
)
from .permissions import (
    can_export,
    can_manage_notebooks,
    can_manage_project,
    can_write_experiment,
    has_eln,
    notebook_manage_problem,
    readable_experiment_ids,
    readable_experiments,
    readable_projects,
)
from .row_views import RowsMixin
from .serializers import (
    AttachmentSerializer,
    CommentSerializer,
    ComponentSerializer,
    ExperimentGroupSerializer,
    ExperimentListSerializer,
    ExperimentSerializer,
    ExperimentValuesSerializer,
    NextCodeSerializer,
    NotebookCreateSerializer,
    NotebookSerializer,
    NotebookUpdateSerializer,
    OnboardSerializer,
    PathwaySerializer,
    PathwayStepSerializer,
    PreviousStepSerializer,
    ProductHitSerializer,
    ProjectSerializer,
    QuickNoteSerializer,
    SignatureSerializer,
    SynthesisCodeCreateSerializer,
    SynthesisCodeSerializer,
    SynthesisCodeUpdateSerializer,
    TemplateNameSerializer,
    TemplateSerializer,
    TrashSerializer,
)


def _err(fn):
    try:
        return fn()
    except services.ElnError as e:
        raise ValidationError({"detail": str(e)}) from e


def _ids(request, limit: int = 1000) -> list[str]:
    ids = request.data.get("ids") or []
    if not isinstance(ids, list) or not ids or len(ids) > limit:
        raise ValidationError({"ids": f"Choose between 1 and {limit}."})
    return [str(i) for i in ids if _is_uuid(str(i))]


def _for_pdf(qs):
    return qs.select_related("owner", "group", "project", "notebook", "parent").prefetch_related(
        "attachments",
        "comments__author",
        "signatures__user",
        "components__container",
        "components__registered_container",
    )


def _pdf_response(data: bytes, filename: str):
    from django.http import HttpResponse

    res = HttpResponse(data, content_type="application/pdf")
    res["Content-Disposition"] = f'attachment; filename="{filename}"'
    return res


class NotebookViewSet(viewsets.ModelViewSet):
    """Lab books (abspace §1). The URL takes the lab book's id or its code (case-insensitive).

    - GET: the lab books the user sees, with `experiment_count` (their non-trashed experiments
      the user sees) and `can_write` / `can_manage` / `can_archive`. Filters: group (or
      group_id), mine, people (students|researchers|professors), active.
    - POST {code, name?, owner_name?, group?}: a shared ownerless lab book (PIs and staff).
      The ChemELN form {group, owner, title, prefix, …} still sets one up for a person.
    - PATCH {name?, archived?}: rename (manage rule) and archive/unarchive (role rank).
    - DELETE: only an empty lab book (trash included).
    """

    serializer_class = NotebookSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        p = self.request.query_params
        people = p.get("people") or None
        qs = labbook.visible_notebooks(
            self.request.user,
            group_id=p.get("group_id") or p.get("group") or None,
            mine=p.get("mine") in ("1", "true"),
            people=people,
        ).annotate(
            campaign_count=Count("campaigns", distinct=True),
            last_entry=Max("experiments__updated_at"),
        )
        if p.get("active") in ("1", "true"):
            qs = qs.filter(is_active=True, archived_at__isnull=True)
        return qs

    def get_object(self):
        return labbook.seen_notebook(self.request.user, self.kwargs["pk"])

    @extend_schema(request=NotebookCreateSerializer, responses={201: NotebookSerializer})
    def create(self, request, *args, **kwargs):
        if "code" in request.data and "prefix" not in request.data:
            s = NotebookCreateSerializer(data=request.data)
            s.is_valid(raise_exception=True)
            d = s.validated_data
            from apps.orgs.models import ResearchGroup

            group = get_object_or_404(ResearchGroup, pk=d["group"]) if d.get("group") else None
            nb = labbook.create_notebook(
                request.user, d["code"], d["name"], d["owner_name"], group=group
            )
            return Response(self.get_serializer(nb).data, status=201)
        return super().create(request, *args, **kwargs)

    def perform_create(self, serializer):
        d = serializer.validated_data
        user = self.request.user
        if not can_manage_notebooks(user, d["group"]):
            raise PermissionDenied("Only the group's PI or a user manager can create lab books.")
        owner = d.get("owner")
        if owner is not None and not owner.memberships.filter(group=d["group"]).exists():
            raise ValidationError({"owner": "The owner must be a member of the group."})
        serializer.save(created_by=user, owner_name=owner.get_full_name()[:100] if owner else "")

    def update(self, request, *args, **kwargs):
        nb = self.get_object()
        data = request.data
        abspace = {k: data[k] for k in ("name", "archived") if k in data}
        other = {k: v for k, v in data.items() if k not in ("name", "archived")}
        if abspace or not other:
            s = NotebookUpdateSerializer(data=abspace, partial=True)
            s.is_valid(raise_exception=True)
            nb = labbook.update_notebook(request.user, nb.prefix, dict(s.validated_data))
        if other:
            if problem := notebook_manage_problem(request.user, nb):
                raise labbook.LabBookError(*problem)
            s = self.get_serializer(nb, data=other, partial=True)
            s.is_valid(raise_exception=True)
            s.save()
        nb = labbook.seen_notebook(request.user, nb.prefix)
        return Response(self.get_serializer(nb).data)

    def destroy(self, request, *args, **kwargs):
        labbook.delete_notebook(request.user, self.kwargs["pk"])
        return Response(status=204)

    @extend_schema(responses=NextCodeSerializer)
    @action(detail=True, methods=["get"], url_path="next-code")
    def next_code(self, request, pk=None):
        """The code the next experiment in this lab book gets (where the user may write)."""
        return Response(labbook.preview_next_code(request.user, pk))

    @extend_schema(request=OnboardSerializer, responses=NotebookSerializer)
    @action(detail=False, methods=["post"])
    @transaction.atomic  # taken initials must not leave a half-made account behind
    def onboard(self, request):
        """One step for a new student: account (if needed), group membership, lab book."""
        import secrets

        from django.contrib.auth.password_validation import validate_password
        from django.core.exceptions import ValidationError as DjangoValidationError

        from apps.accounts.models import User
        from apps.orgs.models import Membership, ResearchGroup, Role

        s = OnboardSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        group = get_object_or_404(ResearchGroup, pk=d["group"])
        if not can_manage_notebooks(request.user, group):
            raise PermissionDenied("Only the group's PI or a user manager can onboard people.")
        if d["role"] == Role.PI and not (
            request.user.has_capability("user_manager") or is_pi(request.user, group)
        ):
            raise PermissionDenied("Only a PI can make someone a PI.")
        temp_password = None
        user = User.objects.filter(email__iexact=d["email"]).first()
        created = user is None
        if created:
            if d["password"]:
                try:
                    validate_password(d["password"])
                except DjangoValidationError as e:
                    raise ValidationError({"password": list(e.messages)}) from e
                pw = d["password"]
            else:
                pw = temp_password = secrets.token_urlsafe(9)
            user = User.objects.create_user(
                email=d["email"],
                password=pw,
                first_name=d["first_name"],
                last_name=d["last_name"],
                initials=d["initials"].upper(),
            )
        Membership.objects.get_or_create(user=user, group=group, defaults={"role": d["role"]})
        prefix = (d["initials"] or user.notebook_prefix())[:8].upper()
        from .identity import prefix_taken

        if prefix_taken(prefix, user.id) or Notebook.objects.filter(prefix__iexact=prefix).exists():
            raise ValidationError(
                {"initials": f"{prefix} is already used by someone else: choose other initials."}
            )
        nb = Notebook.objects.create(
            group=group,
            owner=user,
            owner_name=user.get_full_name()[:100],
            prefix=prefix,
            start_number=d.get("start_number") or 1,
            created_by=request.user,
            title=d["notebook_title"] or f"Lab book of {user.display_name}",
        )
        data = dict(NotebookSerializer(nb, context={"request": request}).data)
        data["temporary_password"] = temp_password  # shown once, to hand over
        data["created_user"] = created
        return Response(data, status=201)

    @action(detail=False, methods=["get"], url_path="check-prefix")
    def check_prefix(self, request):
        """Are these initials free? ?prefix=NMT&owner=<user id> (the owner may reuse their own)."""
        from .identity import prefix_taken

        prefix = (request.query_params.get("prefix") or "").upper().strip()
        if not prefix.isalnum() or len(prefix) > 64:
            return Response(
                {"prefix": prefix, "free": False, "reason": "Letters and digits only, up to 64."}
            )
        owner = request.query_params.get("owner") or request.user.id
        taken = prefix_taken(prefix, owner)
        return Response(
            {
                "prefix": prefix,
                "free": not taken,
                "reason": "Already used by someone else." if taken else "",
            }
        )

    @extend_schema(request=serializers.Serializer)
    @action(detail=False, methods=["post"])
    def pdf(self, request):
        """Whole lab books as one PDF (full record). Body: {"ids": [...]}; each book starts
        with a cover page, then its entries you may read, oldest first."""
        from . import pdf

        ids = _ids(request)
        books = list(
            self.get_queryset()
            .filter(pk__in=ids)
            .select_related("owner", "group")
            .order_by("title")
        )
        if not books:
            raise labbook.LabBookError(404, "Lab book not found")
        readable = readable_experiments(Experiment.objects.all(), request.user)
        groups = [
            (nb, list(_for_pdf(readable.filter(notebook=nb)).order_by("created_at")))
            for nb in books
        ]
        name = books[0].prefix if len(books) == 1 else "lab-books"
        title = books[0].title if len(books) == 1 else f"{len(books)} lab books"
        return _pdf_response(pdf.build([], title=title, books=groups), f"{name}.pdf")

    @action(detail=True, methods=["get"])
    def export(self, request, pk=None):
        """The whole lab book as JSON, to import into another CheMTlab (or keep)."""
        import json

        from django.http import HttpResponse

        from .transfer import export_notebook

        nb = self.get_object()
        res = HttpResponse(
            json.dumps(export_notebook(nb), indent=1, default=str), content_type="application/json"
        )
        res["Content-Disposition"] = f'attachment; filename="labbook-{nb.prefix}.json"'
        return res

    @action(detail=False, methods=["post"], url_path="import")
    def import_book(self, request):
        """Import a lab book exported from CheMTlab. Form fields: file (or data), group, owner
        (default: you), prefix (default: the original initials, if free here)."""
        import json

        from apps.accounts.models import User
        from apps.orgs.models import ResearchGroup

        from .transfer import ImportError_, import_notebook

        group = get_object_or_404(ResearchGroup, pk=request.data.get("group"))
        owner = get_object_or_404(User, pk=request.data.get("owner") or request.user.id)
        if owner.id != request.user.id and not can_manage_notebooks(request.user, group):
            raise PermissionDenied("Only the PI or a user manager can import for someone else.")
        if group.id not in contributor_group_ids(owner) and not owner.is_staff:
            raise ValidationError({"group": "The owner must be a member of the group."})
        f = request.FILES.get("file")
        try:
            data = json.loads(f.read().decode("utf-8")) if f else request.data.get("data")
            if isinstance(data, str):
                data = json.loads(data)
            nb = import_notebook(
                data or {},
                group=group,
                owner=owner,
                user=request.user,
                prefix=request.data.get("prefix") or None,
            )
        except (ValueError, ImportError_) as e:
            raise ValidationError({"detail": str(e)}) from e
        return Response(NotebookSerializer(nb, context={"request": request}).data, status=201)


class ProjectViewSet(viewsets.ModelViewSet):
    """Projects of a group. PIs, PostDocs and PhDs see all of them, students only theirs;
    only the group's PI creates, changes or deletes a project."""

    serializer_class = ProjectSerializer
    permission_classes = [GroupScopedPermission]

    def get_queryset(self):
        qs = readable_projects(
            Project.objects.select_related("group").annotate(
                experiment_count=Count(
                    "experiments", filter=Q(experiments__deleted_at__isnull=True), distinct=True
                ),
                campaign_count=Count("campaigns", distinct=True),
            ),
            self.request.user,
        )
        if group := self.request.query_params.get("group"):
            qs = qs.filter(group=group)
        if status := self.request.query_params.get("status"):
            qs = qs.filter(status=status)
        return qs

    def _check_pi(self, group):
        if not can_manage_project(self.request.user, group):
            raise PermissionDenied("Only the group's PI can create or change projects.")

    def perform_create(self, serializer):
        self._check_pi(serializer.validated_data["group"])
        serializer.save(created_by=self.request.user)

    def perform_update(self, serializer):
        from .permissions import is_sealed

        self._check_pi(serializer.instance.group)
        if is_sealed(serializer.instance):
            raise PermissionDenied("This project is signed and archived.")
        if "group" in serializer.validated_data:
            self._check_pi(serializer.validated_data["group"])
        serializer.save()

    def perform_destroy(self, instance):
        self._check_pi(instance.group)
        if instance.experiments.exists():
            raise ValidationError("Projects with experiments are archived, not deleted.")
        instance.delete()


class TemplateViewSet(viewsets.ModelViewSet):
    """Experiment templates. abspace templates are fixed copies of an experiment
    (POST /experiments/{id}/template/); ChemELN templates made by hand stay. Visible to their
    creator, their group and staff; deleted by the creator, the group's PI or staff."""

    serializer_class = TemplateSerializer
    permission_classes = [GroupScopedPermission]

    def object_group_id(self, obj):
        return obj.group_id

    def get_queryset(self):
        from django.db.models.functions import Lower

        return (
            labbook.visible_templates(self.request.user)
            .select_related("created_by", "source_experiment")
            .order_by(Lower("name"), "created_at")
        )

    def get_object(self):
        obj = get_object_or_404(self.get_queryset(), pk=self.kwargs["pk"])
        return obj

    def perform_create(self, serializer):
        serializer.save(created_by=self.request.user)

    def perform_update(self, serializer):
        if not labbook.may_delete_template(self.request.user, serializer.instance):
            raise PermissionDenied(
                "Only the creator, the professor of their group or an administrator can change "
                "a template"
            )
        serializer.save()

    def perform_destroy(self, tpl):
        if not labbook.may_delete_template(self.request.user, tpl):
            raise PermissionDenied(
                "Only the creator, the professor of their group or an administrator can delete "
                "a template"
            )
        tpl.delete()

    @extend_schema(request=None, responses={201: ExperimentSerializer})
    @action(detail=True, methods=["post"])
    def experiments(self, request, pk=None):
        """A draft in your personal lab book from this template (title = template name)."""
        exp = labbook.experiment_from_template(request.user, self.get_object())
        return Response(_detail(exp, request), status=201)


def _detail(exp, request) -> dict:
    exp = _detail_qs().get(pk=exp.pk)
    return ExperimentSerializer(exp, context={"request": request}).data


def _detail_qs():
    return Experiment.objects.select_related(
        "owner",
        "project",
        "group",
        "notebook",
        "signed_by",
        "witnessed_by",
        "deleted_by",
        "parent",
        "previous_experiment",
    ).prefetch_related(
        "components__container__location",
        "components__registered_container",
        "components__compound",
        "components__synthesis_code",
        "attachments__uploaded_by",
        "comments__author",
        "signatures__user",
        "variants",
        "solvents__compound",
        "solvents__container__location",
        "conditions",
        "analyses",
        "components__source_component__experiment",
    )


def _initial_rows(data, user) -> dict:
    """Rows sent with a new experiment (abspace ExperimentCreate: components, solvents,
    conditions), validated before the experiment is made."""
    from .row_serializers import (
        AnalysisSerializer,
        ComponentInSerializer,
        ConditionSerializer,
        SolventCreateSerializer,
    )

    out = {}
    for key, ser in (
        ("components", ComponentInSerializer),
        ("solvents", SolventCreateSerializer),
        ("conditions", ConditionSerializer),
        ("analyses", AnalysisSerializer),
    ):
        value = data.get(key) if hasattr(data, "get") else None
        if not value:
            out[key] = []
            continue
        s = ser(data=value, many=True)
        s.is_valid(raise_exception=True)
        out[key] = list(s.validated_data)
    limiting = [c.get("step", 1) for c in out["components"] if c.get("is_substrate")]
    if len(set(limiting)) != len(limiting):
        raise labbook.LabBookError(400, "Two rows of the same step cannot both be the limiting one")
    for c in out["components"]:
        rows.check_inventory_links(c.get("compound_id"), c.get("container_id"))
        if c.get("source_component_id") is not None:
            rows.check_source(c["source_component_id"], user)
    for sv in out["solvents"]:
        rows.inventory_link(sv.get("compound_id"), sv.get("container_id"))
    return out


def _create_rows(exp, initial: dict, user) -> None:
    if not any(initial.values()):
        return
    with transaction.atomic():
        for c in initial["components"]:
            rows.new_component(exp, c, user)
        for sv in initial["solvents"]:
            rows.new_solvent(exp, sv)
        for cd in initial["conditions"]:
            rows.new_condition(exp, cd)
        for an in initial["analyses"]:
            rows.new_analysis(exp, {**an, "component_id": None})
    booking.sync_experiment(exp, user)


def _bool(v) -> bool | None:
    if v in (None, ""):
        return None
    return str(v).lower() in ("1", "true", "yes")


def _chosen_group(user, group_id):
    """The research group chosen for a new experiment by someone in several groups (one where
    they may write), else None: the experiment then takes its lab book's group."""
    if not group_id:
        return None
    from apps.orgs.models import ResearchGroup

    labbook.check_id("group", group_id)
    if not (user.is_staff or group_id in {str(g) for g in contributor_group_ids(user)}):
        raise PermissionDenied("You cannot write experiments in that group.")
    return get_object_or_404(ResearchGroup, pk=group_id)


def waiting_to_sign(qs, user):
    """The user's own finished experiments that are not signed yet (Home: To sign)."""
    return qs.filter(owner=user, signed_at__isnull=True, status__in=["completed", "discarded"])


def waiting_to_witness(qs, user):
    """Signed records of colleagues that wait for the user's countersignature (Home: To
    witness): any for staff, otherwise those of the members of the groups the user leads."""
    qs = qs.filter(signed_at__isnull=False, witnessed_at__isnull=True).exclude(owner=user)
    if user.is_staff:
        return qs
    from apps.orgs.models import Membership

    from .permissions import led_group_ids

    led = led_group_ids(user)
    return qs.filter(owner__in=Membership.objects.filter(group__in=led).values("user_id")).exclude(
        signed_by=user
    )


def filter_experiments(qs, request):
    """abspace search_experiments filters (and the ChemELN ones)."""
    from .permissions import visible_author_q  # noqa: F401 - documented dependency

    p = request.query_params
    user = request.user
    if nb := (p.get("notebook") or "").strip():
        qs = qs.filter(Q(notebook__prefix__iexact=nb) | Q(notebook_id=nb if _is_uuid(nb) else None))
    if q := (p.get("q") or "").strip():
        qs = qs.filter(
            Q(code__icontains=q)
            | Q(title__icontains=q)
            | Q(procedure__icontains=q)
            | Q(observations__icontains=q)
            | Q(tags__icontains=q)
            | Q(reaction_type__icontains=q)
            | Q(project__name__icontains=q)
            | Q(components__name__icontains=q)
        ).distinct()
    if project := (p.get("project") or "").strip():
        if project == "none":
            qs = qs.filter(project__isnull=True)
        elif _is_uuid(project):
            qs = qs.filter(project=project)
        else:
            qs = qs.filter(project__name__icontains=project)
    if (exploratory := _bool(p.get("exploratory"))) is not None:
        qs = qs.filter(exploratory=exploratory)
    if status := (p.get("status") or "").strip():
        if status not in ExperimentStatus.values:
            raise ValidationError({"status": "draft, in_progress, completed or discarded"})
        qs = qs.filter(status=status)
    if outcome := p.get("outcome"):
        if outcome == "none":
            qs = qs.filter(outcome__isnull=True)
        elif outcome in ("worked", "failed"):
            qs = qs.filter(outcome=outcome)
        else:
            raise ValidationError({"outcome": "worked, failed or none"})
    if (signed := _bool(p.get("signed"))) is not None:
        qs = qs.filter(signed_at__isnull=not signed)
    if waiting := (p.get("waiting") or "").strip():
        if waiting == "sign":
            qs = waiting_to_sign(qs, user)
        elif waiting == "witness":
            qs = waiting_to_witness(qs, user)
        else:
            raise ValidationError({"waiting": "sign or witness"})
    if "project_is" in p:
        qs = _project_is(qs, p.get("project_is"))
    if "type_is" in p:
        v = p.get("type_is").strip()
        qs = qs.filter(reaction_type=v)
    group_id = p.get("group_id") or None
    mine = p.get("mine") in ("1", "true")
    people = p.get("people") or None
    if mine or people or group_id:
        qs = qs.filter(labbook._author_filter(user, "owner", group_id, mine, people))
    if g := p.get("group"):
        labbook.check_id("group", g)
        qs = qs.filter(group=g)
    if kind := p.get("kind"):
        qs = qs.filter(kind=kind)
    if rt := p.get("reaction_type"):
        qs = qs.filter(reaction_type__icontains=rt)
    if (mr := p.get("min_rating")) and mr.isdigit():
        qs = qs.filter(rating__gte=int(mr))
    if sub := (p.get("structure") or p.get("substructure")):
        qs = qs.filter(pk__in=_substructure_hits(qs, sub, p.get("sub_role", "any")))
    if compound := p.get("compound"):
        labbook.check_id("compound", compound)
        qs = qs.filter(components__compound=compound).distinct()
    return qs


def _project_is(qs, value):
    """project_is: the experiments of one project (its id); '' = those without a project."""
    v = (value or "").strip()
    if not v:
        return qs.filter(project__isnull=True)
    labbook.check_id("project_is", v)
    return qs.filter(project=v)


def _is_uuid(v) -> bool:
    import uuid

    try:
        uuid.UUID(str(v))
        return True
    except ValueError:
        return False


def _sort(qs, sort: str):
    if sort == "code":
        rows = list(qs.values_list("id", "code"))

        def key(r):
            m = re.search(r"-(\d+)$", r[1] or "")
            return (m is None, -(int(m.group(1)) if m else 0), r[1])

        order = [r[0] for r in sorted(rows, key=key)]
        from django.db.models import Case, IntegerField, When

        return (
            qs.order_by(
                Case(
                    *[When(pk=pk, then=i) for i, pk in enumerate(order)],
                    output_field=IntegerField(),
                )
            )
            if order
            else qs
        )
    if sort == "created":
        return qs.order_by("-created_at")
    return qs.order_by(F("started_on").desc(nulls_last=True), "-created_at")


@extend_schema(
    parameters=[
        OpenApiParameter("q", str, description="Code, title, text, project, reagent name"),
        OpenApiParameter("notebook", str, description="Lab book code or id"),
        OpenApiParameter(
            "project", str, description="Project id, 'none' (no project) or name contains"
        ),
        OpenApiParameter("project_is", str, description="Project id ('' = no project)"),
        OpenApiParameter("exploratory", bool, description="Exploratory (idea test) or not"),
        OpenApiParameter("type_is", str, description="Exact experiment type ('' = none)"),
        OpenApiParameter("status", str),
        OpenApiParameter("outcome", str, description="worked | failed | none"),
        OpenApiParameter("signed", bool),
        OpenApiParameter("waiting", str, description="sign or witness: what waits for you"),
        OpenApiParameter("group_id", str, description="Authors who are members of the group"),
        OpenApiParameter("group", str, description="The experiment's group"),
        OpenApiParameter("mine", bool),
        OpenApiParameter(
            "people",
            str,
            description="students | researchers | professors | phds | postdocs | group",
        ),
        OpenApiParameter("kind", str),
        OpenApiParameter("structure", str, description="SMILES/SMARTS substructure"),
        OpenApiParameter("compound", str, description="Experiments using this compound"),
        OpenApiParameter("sort", str, description="date (default) | code | created"),
    ]
)
class ExperimentViewSet(RowsMixin, viewsets.ModelViewSet):
    """Lab-book experiments (abspace §2–§7). Invisible = 404; signed = read-only (409)."""

    permission_classes = [IsAuthenticated]

    def get_serializer_class(self):
        return ExperimentListSerializer if self.action in ("list",) else ExperimentSerializer

    def get_queryset(self):
        user = self.request.user
        if self.action == "list":
            qs = readable_experiments(
                Experiment.objects.select_related(
                    "owner",
                    "project",
                    "group",
                    "notebook",
                    "signed_by",
                    "witnessed_by",
                    "deleted_by",
                    "parent",
                ).prefetch_related("components", "attachments", "variants"),
                user,
            )
            qs = filter_experiments(qs, self.request)
            return _sort(qs, self.request.query_params.get("sort", "date"))
        return readable_experiments(_detail_qs(), user, trash=True)

    def get_object(self):
        exp = self.get_queryset().filter(pk=self.kwargs["pk"]).first()
        if exp is None:
            raise labbook.LabBookError(404, labbook.NOT_FOUND)
        return exp

    # --- create / save ---------------------------------------------------------------------
    @extend_schema(request=ExperimentSerializer, responses={201: ExperimentSerializer})
    def create(self, request, *args, **kwargs):
        """New experiment: in `notebook_code` (or `notebook` id), else the personal lab book,
        with the next free code; `code` by hand only for PIs and staff (CODE-NNN)."""
        user = request.user
        if not has_eln(user):
            raise labbook.LabBookError(403, "Your role has no access to the lab books")
        data = request.data
        nb = labbook.target_notebook(
            user, notebook_code=data.get("notebook_code"), notebook_id=data.get("notebook")
        )
        group = _chosen_group(user, data.get("group")) or nb.group
        s = self.get_serializer(data=data, context={"request": request, "group": group})
        s.is_valid(raise_exception=True)
        for k in ("signed", "counter_signed"):
            s.validated_data.pop(k, None)
        initial = _initial_rows(data, user)
        code = (data.get("code") or "").strip()
        extra = {"owner": user, "notebook": nb, "group": group}
        if code:
            labbook.check_manual_code(user, nb, code)
            with transaction.atomic():
                exp = s.save(code=code, **extra)
        else:
            exp = labbook.save_with_next_code(nb, lambda c: s.save(code=c, **extra))
        services.apply_template(exp)
        _create_rows(exp, initial, user)
        return Response(_detail(exp, request), status=201)

    def update(self, request, *args, **kwargs):
        """PATCH: only the fields sent. Rules (abspace update_experiment): back to Draft is
        refused, the start date is fixed once started, finished_on follows the status, a
        signature locks everything, `signed: true` signs (only Completed or Discarded),
        `counter_signed: true` countersigns. Header X-Text-Base guards the rich texts."""
        partial = kwargs.pop("partial", False)
        user = request.user
        if not has_eln(user):
            raise labbook.LabBookError(403, "Your role has no access to the lab books")
        bases = labbook.parse_text_bases(request.headers.get("X-Text-Base"))
        for k in ("signed", "counter_signed", "title", "status"):
            if k in request.data and request.data[k] is None:
                raise ValidationError({k: f"{k} cannot be null"})
        with transaction.atomic():
            exp = labbook.visible_experiment(user, self.kwargs["pk"], lock=True)
            s = self.get_serializer(exp, data=request.data, partial=partial)
            s.is_valid(raise_exception=True)
            data = s.validated_data
            sign = data.pop("signed", None)
            countersign = data.pop("counter_signed", None)
            todo = labbook.apply_update_rules(exp, user, data, sign, countersign, bases)
            sync = scheme.prepare_update(exp, data, user) if data else None
            if data:
                s.save()
            if sync:
                scheme.finish_update(exp, sync, user)
            if todo["sign"]:
                services.sign(exp, user)
            if todo["countersign"]:
                exp.refresh_from_db()
                services.witness(exp, user)
        return Response(_detail(exp, request))

    def destroy(self, request, *args, **kwargs):
        """Permanent delete, from the trash only (staff)."""
        labbook.delete_for_good(request.user, self.kwargs["pk"])
        return Response(status=204)

    @extend_schema(request=None, responses={204: None})
    @action(detail=True, methods=["delete"])
    def draft(self, request, pk=None):
        """Delete a draft for good (its author or who manages them); the later drafts of the lab
        book move down a number."""
        labbook.delete_draft(request.user, pk)
        return Response(status=204)

    @extend_schema(request=None, responses=ExperimentSerializer)
    @action(detail=True, methods=["post"])
    def trash(self, request, pk=None):
        """Move a draft to the trash (staff). The code stays taken."""
        exp = labbook.trash(request.user, pk)
        return Response(_detail(exp, request))

    @extend_schema(request=None, responses=ExperimentSerializer)
    @action(detail=True, methods=["post"])
    def restore(self, request, pk=None):
        exp = labbook.restore(request.user, pk)
        return Response(_detail(exp, request))

    @extend_schema(request=None, responses={201: ExperimentSerializer})
    @action(detail=True, methods=["post"])
    def duplicate(self, request, pk=None):
        """abspace Duplicate: a draft copy in your personal lab book (no notes, signatures,
        analyses, attachments, yields or product codes)."""
        return Response(_detail(labbook.duplicate(request.user, pk), request), status=201)

    @extend_schema(request=None, responses={201: ExperimentSerializer})
    @action(detail=True, methods=["post"], url_path="duplicate-as-screening")
    def duplicate_as_screening(self, request, pk=None):
        exp = labbook.duplicate(request.user, pk, as_screening=True)
        return Response(_detail(exp, request), status=201)

    @extend_schema(request=TemplateNameSerializer, responses={201: TemplateSerializer})
    @action(detail=True, methods=["post"])
    def template(self, request, pk=None):
        """Save the experiment as a template (a fixed copy) shared with your group."""
        s = TemplateNameSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        tpl = labbook.save_template(request.user, pk, s.validated_data["name"])
        return Response(TemplateSerializer(tpl, context={"request": request}).data, status=201)

    @extend_schema(request=None, responses={201: ExperimentSerializer})
    @action(detail=True, methods=["post"], url_path="next-step")
    def next_step(self, request, pk=None):
        """A new draft continuing this one: its product 1 is the limiting reactant."""
        return Response(_detail(labbook.create_next_step(request.user, pk), request), status=201)

    @extend_schema(request=QuickNoteSerializer, responses=ExperimentSerializer)
    @action(detail=True, methods=["post"], url_path="quick-note")
    def quick_note(self, request, pk=None):
        """Append a stamped paragraph to Notes (or Procedure), server-side under the lock."""
        s = QuickNoteSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        exp = labbook.append_quick_note(
            request.user, pk, s.validated_data["text"], s.validated_data["field"]
        )
        return Response(_detail(exp, request))

    @extend_schema(request=PreviousStepSerializer, responses=ExperimentSerializer)
    @action(detail=True, methods=["put"])
    def previous(self, request, pk=None):
        """Link (by code) or unlink (null) the step this experiment continues."""
        s = PreviousStepSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        exp = labbook.set_previous_step(request.user, pk, s.validated_data.get("code"))
        return Response(_detail(exp, request))

    @extend_schema(responses=PathwaySerializer)
    @action(detail=True, methods=["get"])
    def pathway(self, request, pk=None):
        """The synthetic pathway: back to the first step, then every follower (with depth)."""
        steps = labbook.pathway(request.user, pk)
        depths = {e.id: d for e, d in steps}
        data = PathwayStepSerializer(
            [e for e, _ in steps], many=True, context={"request": request, "depths": depths}
        ).data
        return Response({"steps": data})

    @extend_schema(request=None, responses=SignatureSerializer)
    @action(detail=True, methods=["post"])
    def sign(self, request, pk=None):
        """Same as PATCH {signed: true}."""
        with transaction.atomic():
            exp = labbook.visible_experiment(request.user, pk, lock=True)
            todo = labbook.apply_update_rules(exp, request.user, {}, True, None, {})
            if not todo["sign"]:
                raise labbook.LabBookError(409, "Already signed.")
            sig = services.sign(exp, request.user, request.data.get("meaning", ""))
        return Response(SignatureSerializer(sig).data, status=201)

    @extend_schema(request=None, responses=SignatureSerializer)
    @action(detail=True, methods=["post"])
    def witness(self, request, pk=None):
        """Countersign: same as PATCH {counter_signed: true}."""
        with transaction.atomic():
            exp = labbook.visible_experiment(request.user, pk, lock=True)
            todo = labbook.apply_update_rules(exp, request.user, {}, None, True, {})
            if not todo["countersign"]:
                raise labbook.LabBookError(409, "Already countersigned.")
            sig = services.witness(exp, request.user, request.data.get("meaning", ""))
        return Response(SignatureSerializer(sig).data, status=201)

    @extend_schema(
        parameters=[OpenApiParameter("ids", str, description="Comma-separated ids (≤200)")],
        responses={
            (200, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"): bytes
        },
    )
    @action(detail=False, methods=["get"], url_path="export.xlsx")
    def export_xlsx(self, request):
        """The chosen experiments as an Excel sheet (staff, PIs, PostDocs, PhDs)."""
        from django.http import HttpResponse

        from .export import experiments_xlsx

        if not can_export(request.user):
            raise labbook.LabBookError(403, "Your role does not allow exports")
        ids = [i.strip() for i in (request.query_params.get("ids") or "").split(",") if i.strip()]
        ids = list(dict.fromkeys(i for i in ids if _is_uuid(i)))[:200]
        if not ids:
            raise ValidationError({"detail": "No experiments chosen"})
        qs = readable_experiments(
            Experiment.objects.filter(pk__in=ids)
            .select_related("notebook", "owner", "signed_by", "witnessed_by")
            .prefetch_related("components"),
            request.user,
        )
        order = {i: n for n, i in enumerate(ids)}
        exps = sorted(qs, key=lambda e: order.get(str(e.id), 0))
        res = HttpResponse(
            experiments_xlsx(exps),
            content_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        stamp = timezone.localdate().strftime("%Y%m%d")
        res["Content-Disposition"] = f'attachment; filename="experiments_{stamp}.xlsx"'
        return res

    @extend_schema(request=serializers.Serializer)
    @action(detail=False, methods=["post"])
    def pdf(self, request):
        """Experiments as one PDF, the full record of each. Body: {"ids": [...]}, in the
        order wanted (entries you may not read are left out)."""
        from . import pdf

        ids = _ids(request)
        found = {
            str(e.id): e
            for e in _for_pdf(readable_experiments(Experiment.objects.all(), request.user)).filter(
                pk__in=ids
            )
        }
        exps = [found[i] for i in ids if i in found]
        if not exps:
            raise labbook.LabBookError(404, labbook.NOT_FOUND)
        name = exps[0].code if len(exps) == 1 else "experiments"
        title = (
            f"{exps[0].code} · {exps[0].title}" if len(exps) == 1 else f"{len(exps)} experiments"
        )
        return _pdf_response(pdf.build(exps, title=title), f"{name}.pdf")

    def _writable(self) -> Experiment:
        exp = self.get_object()
        labbook.check_not_trashed(exp, self.request.user)
        labbook.check_author(exp, self.request.user)
        return exp

    def _unlocked(self) -> Experiment:
        return labbook.editable_experiment(self.request.user, self.kwargs["pk"])

    @action(detail=True, methods=["post"])
    def recalculate(self, request, pk=None):
        exp = self._unlocked()
        services.recalculate(exp)
        return Response(ComponentSerializer(exp.components.all(), many=True).data)

    @extend_schema(request=serializers.Serializer)
    @action(detail=True, methods=["post"], url_path="import-reaction")
    def import_reaction(self, request, pk=None):
        """Body: {"reaction": "<RXN or reaction SMILES>", "replace": true, "step": 1}"""
        exp = self._unlocked()
        try:
            step = int(request.data.get("step", 1))
        except (TypeError, ValueError):
            step = 0
        _err(
            lambda: services.import_reaction(
                exp,
                request.data.get("reaction", ""),
                bool(request.data.get("replace", True)),
                step=step,
            )
        )
        services.recalculate(exp)
        exp.refresh_from_db()
        return Response(ExperimentSerializer(exp, context={"request": request}).data)

    @extend_schema(request=serializers.Serializer)
    @action(detail=True, methods=["post"], url_path="apply-template")
    def apply_template(self, request, pk=None):
        """Fill an empty experiment from a template. Body: {"template": "<id>"}"""
        exp = self._unlocked()
        tpl = (
            ExperimentTemplate.objects.filter(
                Q(group__isnull=True) | Q(group__in=contributor_group_ids(request.user))
            )
            .filter(pk=request.data.get("template"))
            .first()
        )
        if tpl is None:
            raise ValidationError({"template": "Choose a template."})
        if exp.components.exists():
            raise ValidationError({"detail": "Templates fill an empty experiment only."})
        exp.template = tpl
        exp.kind = tpl.kind or exp.kind
        if not exp.title:
            exp.title = tpl.name
        exp.save()
        services.apply_template(exp)
        services.recalculate(exp)
        services.sync_scheme(exp, 1)
        exp.refresh_from_db()
        return Response(ExperimentSerializer(exp, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="add-step")
    def add_step(self, request, pk=None):
        """Append an empty step to a multi-step sequence. Body: {"title": ""}"""
        exp = self._unlocked()
        n = services.add_step(exp, str(request.data.get("title", ""))[:200])
        exp.refresh_from_db()
        data = ExperimentSerializer(exp, context={"request": request}).data
        return Response({"step": n, "experiment": data}, status=201)

    @action(detail=True, methods=["post"], url_path="remove-step")
    def remove_step(self, request, pk=None):
        """Body: {"step": 2}"""
        exp = self._unlocked()
        try:
            n = int(request.data.get("step", 0))
        except (TypeError, ValueError):
            n = 0
        _err(lambda: services.remove_step(exp, n))
        exp.refresh_from_db()
        return Response(ExperimentSerializer(exp, context={"request": request}).data)

    @action(detail=True, methods=["post"], url_path="deduct-inventory")
    def deduct_inventory(self, request, pk=None):
        exp = self._writable()
        used = _err(lambda: services.deduct_inventory(exp, request.user))
        return Response({"containers": used})

    @action(detail=True, methods=["get"])
    def verify(self, request, pk=None):
        return Response(services.verify_experiment(self.get_object()))

    @action(detail=True, methods=["get"], url_path="safety")
    def safety_check(self, request, pk=None):
        """Rule-based hazard warnings for the reaction (GHS data, structures, conditions)."""
        return Response(safety.assess(self.get_object()))

    @action(detail=True, methods=["get"], url_path="pick-list")
    def pick_list(self, request, pk=None):
        """The bottles this reaction needs, in the order that walks least on the lab maps (in
        the table's order when the maps are not set up). Each stop lists other bottles of the
        same compound, for when this one is not found."""
        from apps.inventory.models import USABLE_STATUSES
        from apps.inventory.views import visible_containers
        from apps.labs.route import plan

        exp = self.get_object()
        rows = (
            exp.components.exclude(role=ComponentRole.PRODUCT)
            .filter(container__isnull=False)
            .select_related("compound", "container__location", "container__status_by")
            .order_by("step", "position")
        )
        out = plan(list(rows), request.user)
        picked = {s["container"]["id"] for s in out["stops"]}
        for s in out["stops"]:
            cid = s["container"]["compound"]
            others = (
                visible_containers(request.user)
                .filter(compound_id=cid, status__in=USABLE_STATUSES, trashed_at__isnull=True)
                .exclude(id__in=picked)
                .select_related("location")[:3]
                if cid
                else []
            )
            s["others"] = [
                {
                    "id": str(o.id),
                    "place": " · ".join(
                        x for x in [o.location.path if o.location_id else "", o.compartment] if x
                    ),
                    "amount": f"{o.amount.normalize()} {o.unit}",
                    "label_code": o.label_code,
                }
                for o in others
            ]
        unlinked = exp.components.exclude(role=ComponentRole.PRODUCT).filter(container__isnull=True)
        out["unlinked"] = [c.name for c in unlinked if c.name]
        out["experiment"] = {"id": str(exp.id), "code": exp.code, "title": exp.title}
        return Response(out)

    @action(detail=True, methods=["post"], url_path="send-pick-list")
    def send_pick_list(self, request, pk=None):
        """Put the pick-up round on your phone: a notification that opens it there."""
        from apps.notifications.services import notify

        exp = self.get_object()
        n = exp.components.exclude(role=ComponentRole.PRODUCT).filter(container__isnull=False)
        notify(
            request.user,
            "pick_list",
            f"Pick up {n.count()} bottles for {exp.code}",
            exp.title,
            url=f"/pick/{exp.id}",
            email=False,
        )
        return Response({"url": f"/pick/{exp.id}"})

    @action(detail=True, methods=["get"])
    def cost(self, request, pk=None):
        """Reagent costs (bottle used, else cheapest known price) and cost per gram of product."""
        from apps.orders.costing import experiment_cost

        return Response(experiment_cost(self.get_object(), request.user))

    @action(detail=True, methods=["get"])
    def rocrate(self, request, pk=None):
        """Download the experiment as an RO-Crate zip (FAIR, repository-ready)."""
        from django.http import HttpResponse

        exp = self.get_object()
        resp = HttpResponse(rocrate.build(exp), content_type="application/zip")
        resp["Content-Disposition"] = f'attachment; filename="{exp.code}-rocrate.zip"'
        return resp

    def _target_notebook(self, request, src):
        """Copies go to your personal lab book (abspace), or to a lab book you may write in."""
        nb_id = request.data.get("notebook")
        if not nb_id:
            return labbook.ensure_own_notebook(request.user)
        return labbook.target_notebook(request.user, notebook_id=nb_id)

    def _check_clone_allowed(self, request, src, nb):
        if not has_eln(request.user):
            raise PermissionDenied("Your role has no access to the lab books")

    @extend_schema(request=serializers.Serializer, responses=ExperimentSerializer)
    @action(detail=True, methods=["post"])
    def clone(self, request, pk=None):
        """Clone a reaction with changes (ChemELN). Body (all optional): title, notebook,
        scale_factor, keep_amounts, copy_text, conditions {temperature, duration, atmosphere,
        solvent}, changes {"component:<id>:equivalents": 1.5,
        "component:<id>:swap": "<compound>"}."""
        src = self.get_object()
        nb = self._target_notebook(request, src)
        self._check_clone_allowed(request, src, nb)
        d = request.data
        copy = _err(
            lambda: cloning.clone(
                src,
                request.user,
                title=d.get("title") or None,
                notebook=nb,
                scale_factor=float(d["scale_factor"]) if d.get("scale_factor") else None,
                keep_amounts=bool(d.get("keep_amounts", True)),
                copy_text=bool(d.get("copy_text", True)),
                conditions=d.get("conditions") or {},
                changes=d.get("changes") or {},
            )
        )
        return Response(_detail(copy, request), status=201)

    @extend_schema(request=serializers.Serializer, responses=ExperimentListSerializer(many=True))
    @action(detail=True, methods=["post"], url_path="variant-series")
    def variant_series(self, request, pk=None):
        """A series of clones changing one parameter. Body: {target, values: [...]}
        (ChemELN; was /variants/, which now belongs to the abspace screening variants)."""
        src = self.get_object()
        nb = self._target_notebook(request, src)
        self._check_clone_allowed(request, src, nb)
        out = _err(
            lambda: cloning.variants(
                src,
                request.user,
                request.data.get("target", ""),
                request.data.get("values") or [],
                notebook=nb,
            )
        )
        return Response(ExperimentListSerializer(out, many=True).data, status=201)

    @action(detail=True, methods=["get"], url_path="screen-suggestions")
    def screen_suggestions(self, request, pk=None):
        """Variables worth screening for this reaction, pre-filled from its conditions."""
        return Response(cloning.suggest_variables(self.get_object()))

    @extend_schema(request=serializers.Serializer)
    @action(detail=True, methods=["post"])
    def screen(self, request, pk=None):
        """Create a screening campaign for this reaction inside its lab book."""
        src = self.get_object()
        if not can_write_experiment(request.user, src):
            raise PermissionDenied("You can only edit and sign your own experiments")
        d = request.data
        camp = _err(
            lambda: cloning.screen_reaction(
                src,
                request.user,
                title=d.get("title", ""),
                variables=d.get("variables") or [],
                responses=d.get("responses") or [],
                design=d.get("design", "full_factorial"),
                n=int(d.get("n", 12)),
                levels=int(d.get("levels", 3)),
                equipment=d.get("equipment", "manual"),
                plate_format=int(d.get("plate_format", 96)),
            )
        )
        return Response({"id": str(camp.id), "runs": camp.runs.count()}, status=201)


class ComponentViewSet(viewsets.ModelViewSet):
    serializer_class = ComponentSerializer
    permission_classes = [GroupScopedPermission]

    def object_group_id(self, obj):
        return obj.experiment.group_id

    def get_queryset(self):
        qs = ReactionComponent.objects.select_related("experiment", "container", "compound")
        if not self.request.user.is_staff:
            qs = qs.filter(experiment__in=readable_experiment_ids(self.request.user))
        if exp := self.request.query_params.get("experiment"):
            qs = qs.filter(experiment=exp)
        return qs

    def _check(self, exp: Experiment):
        """404 / 409 trashed / 409 signed / 403 not the author (abspace _check_editable)."""
        if not readable_experiments(
            Experiment.objects.filter(pk=exp.pk), self.request.user, trash=True
        ).exists():
            raise labbook.LabBookError(404, labbook.NOT_FOUND)
        labbook.check_editable(exp, self.request.user)

    def _save(self, serializer):
        exp = serializer.validated_data.get("experiment") or serializer.instance.experiment
        if serializer.instance is not None:
            i = serializer.instance
            if exp.pk != i.experiment_id:
                raise ValidationError({"experiment": "A row cannot move to another experiment."})
            serializer._old = (i.step, i.role, i.smiles)
        self._check(exp)
        step = serializer.validated_data.get("step")
        if step is not None and not 1 <= step <= services.step_count(exp):
            raise ValidationError({"step": f"There is no step {step}."})
        comp = serializer.save()
        services.fill_from_compound(comp)
        if comp.is_limiting:
            exp.components.filter(step=comp.step).exclude(pk=comp.pk).update(is_limiting=False)
        comp.save()
        typed = next((f for f in services.AMOUNT_FIELDS if f in self.request.data), "")
        if "equivalents" in self.request.data:
            typed = ""  # equivalents typed: amounts follow from them
        services.recalculate(exp, typed=comp, typed_field=typed)
        # the scheme follows the table
        old = getattr(serializer, "_old", None)
        if old and old != (comp.step, comp.role, comp.smiles):
            services.sync_scheme(exp, old[0], removed=(old[1], old[2]))
        services.sync_scheme(exp, comp.step)
        # bottles are booked out as soon as a row has an amount, whatever the status
        booking.sync_experiment(exp, self.request.user)

    perform_create = _save
    perform_update = _save

    def perform_destroy(self, comp):
        self._check(comp.experiment)
        exp = comp.experiment
        booking.release_component(comp, self.request.user)
        gone = (comp.step, comp.role, comp.smiles)
        comp.delete()
        services.recalculate(exp)
        services.sync_scheme(exp, gone[0], removed=gone[1:])
        booking.sync_experiment(exp, self.request.user)

    @action(detail=True, methods=["post"])
    def register(self, request, pk=None):
        """Put the isolated product into the inventory as a new container."""
        comp = self.get_object()
        labbook.check_not_trashed(comp.experiment, request.user)
        labbook.check_author(comp.experiment, request.user)
        loc = request.data.get("location")
        location = get_object_or_404(Location, pk=loc) if loc else None
        container = _err(
            lambda: services.register_product(
                comp,
                request.user,
                name=request.data.get("name", ""),
                location=location,
                amount_mg=request.data.get("amount_mg"),
            )
        )
        return Response(ContainerSerializer(container).data, status=201)


MAX_UPLOAD = 20 * 1024 * 1024


class AttachmentViewSet(viewsets.ModelViewSet):
    serializer_class = AttachmentSerializer
    permission_classes = [GroupScopedPermission]
    parser_classes = [MultiPartParser, FormParser, JSONParser]
    http_method_names = ["get", "post", "patch", "delete", "head", "options"]

    def object_group_id(self, obj):
        return obj.experiment.group_id

    def get_queryset(self):
        qs = Attachment.objects.select_related("experiment", "uploaded_by")
        if not self.request.user.is_staff:
            qs = qs.filter(experiment__in=readable_experiment_ids(self.request.user))
        if exp := self.request.query_params.get("experiment"):
            qs = qs.filter(experiment=exp)
        return qs

    def perform_create(self, serializer):
        exp = serializer.validated_data["experiment"]
        if not readable_experiments(
            Experiment.objects.filter(pk=exp.pk), self.request.user, trash=True
        ).exists():
            raise labbook.LabBookError(404, labbook.NOT_FOUND)
        labbook.check_editable(exp, self.request.user)
        f = serializer.validated_data.get("file")
        if f is not None and f.size > MAX_UPLOAD:
            raise labbook.LabBookError(413, "The file is larger than 20 MB")
        if f is not None and not f.size:
            raise ValidationError({"file": f"{f.name} is empty"})
        link = serializer.validated_data.get("link", "")
        name = f.name if f else (link.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1] or link)
        serializer.save(uploaded_by=self.request.user, name=name[:255])

    def _check(self, att):
        labbook.check_editable(att.experiment, self.request.user)

    @extend_schema(
        parameters=[OpenApiParameter("size", str, description="full | thumb")],
        responses={(200, "image/*"): bytes},
    )
    @action(detail=True, methods=["get"])
    def image(self, request, pk=None):
        """The picture (size=full) or a WebP thumbnail, long side 320 px (size=thumb)."""
        from django.http import HttpResponse, HttpResponseNotModified

        from .uploads import image_type, thumbnail

        att = self.get_object()
        size = "thumb" if request.query_params.get("size") == "thumb" else "full"
        if not att.file:
            raise labbook.LabBookError(404, "Image not found")
        with att.file.open("rb") as fh:
            data = fh.read()
        mime = image_type(data)
        if mime is None:
            raise labbook.LabBookError(404, "Image not found")
        etag = f'"att-{att.id}-{size}"'
        if etag in request.headers.get("If-None-Match", "").replace("W/", ""):
            return HttpResponseNotModified()
        if size == "thumb":
            data, mime = thumbnail(data) or (data, mime)
        res = HttpResponse(data, content_type=mime)
        res["ETag"] = etag
        res["Cache-Control"] = "private, no-cache"
        res["X-Content-Type-Options"] = "nosniff"
        return res

    def perform_update(self, serializer):
        # Only the description and kind can change: a new file is a new attachment (its
        # checksum is part of the signed record), and files do not move between experiments.
        att = serializer.instance
        self._check(att)
        d = serializer.validated_data
        if "file" in d or "link" in d or d.get("experiment", att.experiment) != att.experiment:
            raise ValidationError({"detail": "Upload a new file instead of replacing this one."})
        serializer.save()

    def perform_destroy(self, att):
        self._check(att)
        att.delete()


class CommentViewSet(viewsets.ModelViewSet):
    serializer_class = CommentSerializer
    permission_classes = [GroupScopedPermission]
    http_method_names = ["get", "post", "head", "options"]

    def object_group_id(self, obj):
        return obj.experiment.group_id

    def get_queryset(self):
        qs = Comment.objects.select_related("author")
        if not self.request.user.is_staff:
            qs = qs.filter(experiment__in=readable_experiment_ids(self.request.user))
        if exp := self.request.query_params.get("experiment"):
            qs = qs.filter(experiment=exp)
        return qs

    def perform_create(self, serializer):
        exp = serializer.validated_data["experiment"]
        readable = readable_experiment_ids(self.request.user).filter(pk=exp.pk).exists()
        if not readable:
            raise PermissionDenied("You cannot comment on this experiment.")
        serializer.save(author=self.request.user, is_addendum=exp.is_locked)


@api_view(["GET"])
def ledger_status(request):
    """Integrity check of the whole signature chain."""
    return Response(services.verify_ledger())


def _substructure_hits(qs, text: str, role: str) -> list:
    """Experiments with a reaction component containing the query (SMILES, SMARTS or molfile)."""
    from apps.chemistry import rdkit_utils

    try:
        query = rdkit_utils.query_mol(text)
    except rdkit_utils.InvalidStructure as e:
        raise ValidationError({"substructure": str(e)}) from e
    rows = ReactionComponent.objects.filter(experiment__in=qs).exclude(smiles="")
    if role in ("product", "reactant", "reagent", "catalyst", "solvent"):
        rows = rows.filter(role=role)
    elif role == "starting":
        rows = rows.filter(role__in=["reactant", "reagent", "catalyst"])
    hits, cache = set(), {}
    for exp_id, smi in rows.values_list("experiment_id", "smiles").iterator():
        if exp_id in hits:
            continue
        if smi not in cache:
            cache[smi] = rdkit_utils.has_substructure(smi, query)
        if cache[smi]:
            hits.add(exp_id)
    return list(hits)


@api_view(["GET"])
def dashboard(request):
    """Everything the home page needs in one call: my work, things waiting for me, activity."""
    from apps.orders.models import Order, OrderStatus
    from apps.screening.models import Campaign

    user = request.user
    groups = contributor_group_ids(user)
    exps = readable_experiments(Experiment.objects.all(), user)
    mine = exps.filter(owner=user)
    to_witness = waiting_to_witness(exps, user)
    to_sign = waiting_to_sign(exps, user)
    orders = Order.objects.filter(group__in=inventory_group_ids(user))

    approvable = Order.objects.filter(status=OrderStatus.SUBMITTED)
    if not user.has_capability("order_approver"):
        approvable = approvable.filter(group__in=pi_group_ids(user))
    try:
        from apps.instruments.models import InboxFile, InboxStatus

        inbox = InboxFile.objects.filter(status=InboxStatus.PENDING)
        if not user.is_staff:
            inbox = inbox.filter(
                Q(instrument__group__isnull=True) | Q(instrument__group__in=groups)
            )
        inbox_count = inbox.count()
    except Exception:  # noqa: BLE001 - optional module
        inbox_count = 0

    def brief(e):
        return {
            "id": str(e.id),
            "code": e.code,
            "title": e.title,
            "status": e.status,
            "owner": e.owner.display_name,
            "updated_at": e.updated_at,
            "reaction_smiles": e.reaction_smiles,
        }

    from apps.screening.access import readable_campaigns

    campaigns = readable_campaigns(Campaign.objects.filter(status="running"), user).annotate(
        runs_total=Count("runs"), runs_done=Count("runs", filter=Q(runs__status="done"))
    )[:5]
    return Response(
        {
            "counts": {
                "my_open": mine.filter(status__in=["draft", "in_progress"]).count(),
                "to_sign": to_sign.count(),
                "to_witness": to_witness.count(),
                "orders_to_approve": approvable.count(),
                "deliveries": orders.filter(
                    status__in=[OrderStatus.ORDERED, OrderStatus.PARTIAL]
                ).count(),
                "my_orders_open": orders.filter(
                    requested_by=user, status__in=OrderStatus.OPEN
                ).count(),
                "inbox": inbox_count,
            },
            "recent": [brief(e) for e in mine.select_related("owner").order_by("-updated_at")[:6]],
            "to_witness": [brief(e) for e in to_witness.select_related("owner")[:5]],
            "to_sign": [brief(e) for e in to_sign.select_related("owner")[:5]],
            "campaigns": [
                {"id": str(c.id), "title": c.title, "done": c.runs_done, "total": c.runs_total}
                for c in campaigns
            ],
        }
    )


# --- abspace lab-book endpoints -------------------------------------------------------------


@extend_schema(responses=NextCodeSerializer)
@api_view(["GET"])
def next_code(request):
    """The code of your next experiment in your personal lab book (nothing is created)."""
    if not has_eln(request.user):
        raise labbook.LabBookError(403, "Your role has no access to the lab books")
    return Response(labbook.preview_own_next_code(request.user))


@extend_schema(request=None, responses={201: ExperimentSerializer})
@api_view(["POST"])
def new_screening(request):
    """A new screening in your lab book: one reaction and its variants A, B, C…"""
    exp = labbook.create_screening(request.user)
    return Response(_detail(exp, request), status=201)


@extend_schema(responses=TrashSerializer)
@api_view(["GET"])
def trash_list(request):
    """Experiments in the trash (newest first) and the last 20 permanent deletions (staff)."""
    data = labbook.trash_list(request.user)
    items = data["items"].prefetch_related("components", "attachments", "variants")
    return Response(
        {
            "items": ExperimentListSerializer(items, many=True, context={"request": request}).data,
            "deleted": data["deleted"],
        }
    )


@extend_schema(
    parameters=[
        OpenApiParameter("by", str, description="project | type", required=True),
        OpenApiParameter("group_id", str),
        OpenApiParameter("mine", bool),
        OpenApiParameter("people", str),
        OpenApiParameter("project_is", str, description="Project id ('' = no project)"),
        OpenApiParameter("exploratory", bool),
    ],
    responses=ExperimentGroupSerializer(many=True),
)
@api_view(["GET"])
def experiment_groups(request):
    """Projects (or types) of the experiments you see, with counts, the authors' research groups
    and the last change; "not set" (null) last."""
    p = request.query_params
    qs = readable_experiments(Experiment.objects.all(), request.user)
    mine, people, group_id = p.get("mine") in ("1", "true"), p.get("people"), p.get("group_id")
    if mine or people or group_id:
        qs = qs.filter(labbook._author_filter(request.user, "owner", group_id, mine, people))
    if "project_is" in p:
        qs = _project_is(qs, p.get("project_is"))
    if (exploratory := _bool(p.get("exploratory"))) is not None:
        qs = qs.filter(exploratory=exploratory)
    return Response(labbook.experiment_groups(request.user, qs, p.get("by", "")))


@extend_schema(responses=ExperimentValuesSerializer)
@api_view(["GET"])
def experiment_values(request):
    """Projects and types already used in the experiments you see (suggestions)."""
    return Response(labbook.field_values(request.user))


@extend_schema(
    parameters=[
        OpenApiParameter("q", str),
        OpenApiParameter("exclude_experiment", str),
        OpenApiParameter("limit", int),
    ],
    responses=ProductHitSerializer(many=True),
)
@api_view(["GET"])
def products(request):
    """Products of the experiments you see, by name or experiment code (or exact SMILES)."""
    p = request.query_params
    q = (p.get("q") or "").strip()
    try:
        limit = min(max(int(p.get("limit") or 8), 1), 50)
    except ValueError:
        limit = 8
    exps = readable_experiments(Experiment.objects.all(), request.user)
    rows = ReactionComponent.objects.filter(
        role=ComponentRole.PRODUCT, experiment__in=exps
    ).select_related("experiment")
    if q:
        from .chem import smiles_in_text

        typed = smiles_in_text(q)
        rows = rows.filter(
            Q(name__icontains=q)
            | Q(alternate_name__icontains=q)
            | Q(experiment__code__icontains=q)
            | Q(smiles=typed or q)
        )
    if (ex := p.get("exclude_experiment")) and _is_uuid(ex):
        rows = rows.exclude(experiment_id=ex)
    rows = rows.order_by("-experiment__code", "created_at")[:limit]
    return Response(
        [
            {
                "component_id": str(c.id),
                "name": c.name,
                "smiles": c.smiles,
                "molecular_weight": c.mw,
                "experiment_id": str(c.experiment_id),
                "experiment_code": c.experiment.code,
            }
            for c in rows
        ]
    )


@extend_schema(
    request="apps.eln.row_serializers.StoichiometrySerializer",
    responses="apps.eln.row_serializers.StoichiometryResultSerializer",
)
@api_view(["POST"])
@permission_classes([AllowAny])
def stoichiometry_calculate(request):
    """mmol, mass and volume of a reagent from the limiting one (no login, stateless)."""
    from .row_serializers import StoichiometrySerializer

    s = StoichiometrySerializer(data=request.data)
    s.is_valid(raise_exception=True)
    return Response(rows.calculate_stoichiometry(s.validated_data))


class ReactionCheckSerializer(serializers.Serializer):
    reaction_smiles = serializers.CharField(max_length=5000)
    experiment_id = serializers.UUIDField()


@extend_schema(request=ReactionCheckSerializer, responses=serializers.DictField())
@api_view(["POST"])
def reaction_check(request):
    """The drawn (unsaved) scheme compared with the experiment's rows (abspace
    /api/chemistry/reaction-check)."""
    s = ReactionCheckSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    exp = labbook.visible_experiment(request.user, s.validated_data["experiment_id"])
    if exp.deleted_at is not None:
        raise labbook.LabBookError(404, labbook.NOT_FOUND)
    return Response(scheme.reaction_check(exp, s.validated_data["reaction_smiles"], request.user))


@extend_schema(
    parameters=[OpenApiParameter("q", str, description="Name or CAS number")],
    responses=serializers.DictField(),
)
@api_view(["GET"])
def resolve_structure(request):
    """Name or CAS → structure: your inventory first; PubChem only when the administrator
    allowed external lookups (CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS), sending only the name or CAS."""
    from . import resolve

    return Response(resolve.resolve(request.query_params.get("q", "")))


class SynthesisCodeViewSet(viewsets.GenericViewSet):
    """Product codes {experiment code}-{n} (abspace §2.6).

    GET ?experiment=<id>: the experiment's codes. POST {component}: assign the next code to a
    product row. PATCH {code?, compound?}: rename (editor, not signed) or link to an inventory
    compound (editor or inventory users, also after signing)."""

    serializer_class = SynthesisCodeSerializer
    permission_classes = [IsAuthenticated]
    queryset = SynthesisCode.objects.none()

    @extend_schema(parameters=[OpenApiParameter("experiment", str, required=True)])
    def list(self, request):
        exp = labbook.visible_experiment(request.user, request.query_params.get("experiment"))
        codes = exp.synthesis_codes.order_by("sequence")
        return Response(SynthesisCodeSerializer(codes, many=True).data)

    @extend_schema(request=SynthesisCodeCreateSerializer, responses={201: SynthesisCodeSerializer})
    def create(self, request):
        from . import product_codes

        s = SynthesisCodeCreateSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        sc = product_codes.assign(request.user, s.validated_data["component"])
        return Response(SynthesisCodeSerializer(sc).data, status=201)

    @extend_schema(request=SynthesisCodeUpdateSerializer, responses=SynthesisCodeSerializer)
    def partial_update(self, request, pk=None):
        from . import product_codes

        sc = product_codes.update(request.user, pk, request.data)
        return Response(SynthesisCodeSerializer(sc).data)
