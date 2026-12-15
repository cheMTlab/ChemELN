from django.db import transaction
from django.db.models import Count, Max, Q
from django.shortcuts import get_object_or_404
from drf_spectacular.utils import OpenApiParameter, extend_schema
from rest_framework import serializers, viewsets
from rest_framework.decorators import action, api_view
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import IsAuthenticated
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
    research_group_ids,
)

from . import cloning, rocrate, safety, services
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
)
from .permissions import (
    can_manage_notebooks,
    can_manage_project,
    can_read_notebook,
    can_write_experiment,
    can_write_notebook,
    readable_experiment_ids,
    readable_experiments,
    readable_notebook_filter,
    readable_projects,
)
from .serializers import (
    AttachmentSerializer,
    CommentSerializer,
    ComponentSerializer,
    ExperimentListSerializer,
    ExperimentSerializer,
    NotebookSerializer,
    OnboardSerializer,
    ProjectSerializer,
    SignatureSerializer,
    TemplateSerializer,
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
    return [str(i) for i in ids]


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
    """Personal lab books. PIs and user managers create them for students; the owner writes."""

    serializer_class = NotebookSerializer
    permission_classes = [GroupScopedPermission]

    def get_permissions(self):
        if self.action == "pdf":  # read-only, filtered to what you may read
            return [IsAuthenticated()]
        return super().get_permissions()

    def object_group_id(self, obj):
        return obj.group_id

    def get_queryset(self):
        qs = readable_notebook_filter(
            Notebook.objects.select_related("group", "owner"), self.request.user
        ).annotate(
            experiment_count=Count("experiments", distinct=True),
            campaign_count=Count("campaigns", distinct=True),
            last_entry=Max("experiments__updated_at"),
        )
        p = self.request.query_params
        if p.get("mine") in ("1", "true"):
            qs = qs.filter(owner=self.request.user)
        if g := p.get("group"):
            qs = qs.filter(group=g)
        if p.get("active") in ("1", "true"):
            qs = qs.filter(is_active=True)
        return qs

    def get_object(self):
        nb = super().get_object()
        if not can_read_notebook(self.request.user, nb):
            raise PermissionDenied()
        return nb

    def perform_create(self, serializer):
        d = serializer.validated_data
        user = self.request.user
        if not can_manage_notebooks(user, d["group"]):
            raise PermissionDenied("Only the group's PI or a user manager can create lab books.")
        if not d["owner"].memberships.filter(group=d["group"]).exists():
            raise ValidationError({"owner": "The owner must be a member of the group."})
        serializer.save(created_by=user)

    def perform_update(self, serializer):
        nb = serializer.instance
        if not can_manage_notebooks(self.request.user, nb.group):
            allowed = {"title", "description"}
            if nb.owner_id != self.request.user.id or set(serializer.validated_data) - allowed:
                raise PermissionDenied("Only the PI or a user manager can change this.")
        serializer.save()

    def perform_destroy(self, nb):
        if not can_manage_notebooks(self.request.user, nb.group):
            raise PermissionDenied()
        if nb.experiments.exists():
            raise ValidationError("Lab books with entries are archived, not deleted.")
        nb.delete()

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
        from .models import prefix_taken

        if prefix_taken(prefix, user.id):
            raise ValidationError(
                {"initials": f"{prefix} is already used by someone else: choose other initials."}
            )
        nb = Notebook.objects.create(
            group=group,
            owner=user,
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
        from .models import prefix_taken

        prefix = (request.query_params.get("prefix") or "").upper().strip()
        if not prefix.isalnum() or len(prefix) > 8:
            return Response(
                {"prefix": prefix, "free": False, "reason": "Letters and digits only, up to 8."}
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
            Project.objects.select_related("group").annotate(experiment_count=Count("experiments")),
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
        self._check_pi(serializer.instance.group)
        if "group" in serializer.validated_data:
            self._check_pi(serializer.validated_data["group"])
        serializer.save()

    def perform_destroy(self, instance):
        self._check_pi(instance.group)
        if instance.experiments.exists():
            raise ValidationError("Projects with experiments are archived, not deleted.")
        instance.delete()


class TemplateViewSet(viewsets.ModelViewSet):
    serializer_class = TemplateSerializer
    permission_classes = [GroupScopedPermission]

    def object_group_id(self, obj):
        return obj.group_id

    def get_queryset(self):
        return ExperimentTemplate.objects.filter(
            Q(group__isnull=True) | Q(group__in=contributor_group_ids(self.request.user))
        )


@extend_schema(
    parameters=[
        OpenApiParameter("q", str, description="Code, title, tag or text"),
        OpenApiParameter("project", str),
        OpenApiParameter("group", str),
        OpenApiParameter("status", str),
        OpenApiParameter("kind", str),
        OpenApiParameter("mine", bool),
        OpenApiParameter("compound", str, description="Experiments using this compound"),
    ]
)
class ExperimentViewSet(viewsets.ModelViewSet):
    """Notebook entries. Group members write; viewers read. Signed entries are read-only."""

    permission_classes = [GroupScopedPermission]

    def get_permissions(self):
        if self.action == "pdf":  # read-only, filtered to what you may read
            return [IsAuthenticated()]
        return super().get_permissions()

    def get_serializer_class(self):
        return ExperimentListSerializer if self.action == "list" else ExperimentSerializer

    def get_queryset(self):
        user = self.request.user
        qs = Experiment.objects.select_related(
            "owner", "project", "group", "signed_by", "witnessed_by"
        )
        qs = readable_experiments(qs, user)
        if self.action == "list" and (nb := self.request.query_params.get("notebook")):
            qs = qs.filter(notebook=nb)
        if self.action == "list":
            p = self.request.query_params
            qs = qs.annotate(
                best_yield=Max(
                    "components__yield_percent",
                    filter=Q(components__role=ComponentRole.PRODUCT),
                )
            )
            if q := p.get("q"):
                qs = qs.filter(
                    Q(code__icontains=q)
                    | Q(title__icontains=q)
                    | Q(procedure__icontains=q)
                    | Q(observations__icontains=q)
                    | Q(tags__icontains=q)
                    | Q(reaction_type__icontains=q)
                    | Q(components__name__icontains=q)
                ).distinct()
            if rt := p.get("reaction_type"):
                qs = qs.filter(reaction_type__icontains=rt)
            if (mr := p.get("min_rating")) and mr.isdigit():
                qs = qs.filter(rating__gte=int(mr))
            if sub := p.get("substructure"):
                qs = qs.filter(pk__in=_substructure_hits(qs, sub, p.get("sub_role", "any")))
            for field in ("project", "group", "status", "kind"):
                if v := p.get(field):
                    qs = qs.filter(**{field: v})
            if p.get("mine") in ("1", "true"):
                qs = qs.filter(owner=user)
            if compound := p.get("compound"):
                qs = qs.filter(components__compound=compound).distinct()
            qs = qs.order_by("-created_at")
        else:
            qs = qs.prefetch_related(
                "components__container",
                "components__registered_container",
                "attachments__uploaded_by",
                "comments__author",
                "signatures__user",
            )
        return qs

    def perform_create(self, serializer):
        exp = serializer.save(owner=self.request.user)
        services.apply_template(exp)

    def _why_not_deletable(self, exp) -> str:
        """Only planned entries, by their author, can be deleted (anything else is the record)."""
        if exp.is_locked:
            return "Signed experiments cannot be deleted."
        if exp.status != ExperimentStatus.PLANNED:
            return "Only planned experiments can be deleted."
        if exp.owner_id != self.request.user.id and not self.request.user.is_staff:
            return "Only the author can delete an experiment."
        return ""

    @transaction.atomic
    def _delete(self, exp) -> None:
        for c in exp.components.all():  # booked amounts go back to their bottles
            booking.release_component(c, self.request.user)
        exp.delete()

    def perform_destroy(self, exp):
        if why := self._why_not_deletable(exp):
            if why.startswith("Only the author"):
                raise PermissionDenied(why)
            raise ValidationError({"detail": why})
        self._delete(exp)

    @extend_schema(request=serializers.Serializer)
    @action(detail=False, methods=["post"], url_path="bulk-delete")
    def bulk_delete(self, request):
        """Delete several planned experiments. Body: {"ids": [...]}. Entries that cannot be
        deleted are left alone and listed with the reason."""
        ids = request.data.get("ids") or []
        if not isinstance(ids, list) or len(ids) > 500:
            raise ValidationError({"ids": "Give a list of up to 500 experiments."})
        deleted, skipped = [], []
        for exp in self.get_queryset().filter(pk__in=[str(i) for i in ids]):
            if why := self._why_not_deletable(exp):
                skipped.append({"id": str(exp.id), "code": exp.code, "reason": why})
            else:
                deleted.append(exp.code)
                self._delete(exp)
        return Response({"deleted": deleted, "skipped": skipped})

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
        name = exps[0].code if len(exps) == 1 else "experiments"
        title = (
            f"{exps[0].code} · {exps[0].title}" if len(exps) == 1 else f"{len(exps)} experiments"
        )
        return _pdf_response(pdf.build(exps, title=title), f"{name}.pdf")

    def _writable(self) -> Experiment:
        exp = self.get_object()
        if not can_write_experiment(self.request.user, exp):
            raise PermissionDenied("You cannot change this experiment.")
        return exp

    def _unlocked(self) -> Experiment:
        exp = self._writable()
        if exp.is_locked:
            raise ValidationError({"detail": "Signed experiments cannot be changed."})
        return exp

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

    @action(detail=True, methods=["post"])
    def sign(self, request, pk=None):
        exp = self._writable()
        sig = _err(lambda: services.sign(exp, request.user, request.data.get("meaning", "")))
        return Response(SignatureSerializer(sig).data, status=201)

    @action(detail=True, methods=["post"])
    def witness(self, request, pk=None):
        exp = self.get_object()
        sig = _err(lambda: services.witness(exp, request.user, request.data.get("meaning", "")))
        return Response(SignatureSerializer(sig).data, status=201)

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

    def perform_update(self, serializer):
        if not can_write_experiment(self.request.user, serializer.instance):
            raise PermissionDenied("Only the owner of this lab book (or the PI) can change it.")
        serializer.save()

    def _target_notebook(self, request, src):
        nb_id = request.data.get("notebook")
        if not nb_id:
            nb = src.notebook
            if nb and not can_write_experiment(request.user, src):
                # Cloning someone else's entry: use my own active lab book in that group.
                nb = Notebook.objects.filter(
                    owner=request.user, group=src.group, is_active=True
                ).first()
            return nb
        nb = get_object_or_404(Notebook, pk=nb_id)
        if not can_write_notebook(request.user, nb):
            raise PermissionDenied("You cannot add entries to that lab book.")
        return nb

    def _check_clone_allowed(self, request, src, nb):
        if nb is None and src.group_id not in contributor_group_ids(request.user):
            raise PermissionDenied("You are not a member of this group.")

    @action(detail=True, methods=["post"])
    def duplicate(self, request, pk=None):
        """Repeat as-is (kept for compatibility; see `clone` for options)."""
        return self.clone(request, pk)

    @extend_schema(request=serializers.Serializer, responses=ExperimentSerializer)
    @action(detail=True, methods=["post"])
    def clone(self, request, pk=None):
        """Clone a reaction. Body (all optional): title, notebook, scale_factor, keep_amounts,
        copy_text, conditions {temperature, duration, atmosphere, solvent},
        changes {"component:<id>:equivalents": 1.5, "component:<id>:swap": "<compound>"}."""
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
        return Response(ExperimentSerializer(copy, context={"request": request}).data, status=201)

    @extend_schema(request=serializers.Serializer, responses=ExperimentListSerializer(many=True))
    @action(detail=True, methods=["post"])
    def variants(self, request, pk=None):
        """A series of clones changing one parameter. Body: {target, values: [...]}"""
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
            raise PermissionDenied("Only the owner of this lab book (or the PI) can screen it.")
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
        if not can_write_experiment(self.request.user, exp):
            raise PermissionDenied("You cannot change this experiment.")
        if exp.is_locked:
            raise ValidationError({"detail": "Signed experiments cannot be changed."})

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
        if not can_write_experiment(request.user, comp.experiment):
            raise PermissionDenied("You cannot change this experiment.")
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
        if not can_write_experiment(self.request.user, exp):
            raise PermissionDenied("You cannot change this experiment.")
        if exp.is_locked:
            raise ValidationError({"detail": "Signed experiments cannot get new attachments."})
        f = serializer.validated_data.get("file")
        link = serializer.validated_data.get("link", "")
        name = f.name if f else (link.replace("\\", "/").rstrip("/").rsplit("/", 1)[-1] or link)
        serializer.save(uploaded_by=self.request.user, name=name[:255])

    def _check(self, att):
        if not can_write_experiment(self.request.user, att.experiment):
            raise PermissionDenied("You cannot change this experiment.")
        if att.experiment.is_locked:
            raise ValidationError({"detail": "Attachments of signed experiments are permanent."})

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
    to_witness = exps.filter(signed_at__isnull=False, witnessed_at__isnull=True).exclude(owner=user)
    if not user.is_staff:
        to_witness = to_witness.filter(group__in=research_group_ids(user))
    to_sign = mine.filter(signed_at__isnull=True, status__in=["completed", "failed"])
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
                "my_open": mine.filter(status__in=["planned", "in_progress"]).count(),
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
