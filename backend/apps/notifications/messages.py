"""Group message boards: @mentions of people (or @all), tasks for the people mentioned."""

from __future__ import annotations

from django.db.models import Count, Q
from django.utils import timezone
from rest_framework import mixins, serializers, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response

from apps.orgs.models import ROLE_RANK, Membership, Role
from apps.orgs.permissions import group_ids_with_role

from .models import GroupMessage
from .services import notify


def _role(user, group_id) -> str | None:
    if user.is_staff:
        return Role.ADMIN
    m = Membership.objects.filter(user=user, group_id=group_id).only("role").first()
    return m.role if m else None


def group_members(group_id):
    from apps.accounts.models import User

    return User.objects.filter(memberships__group_id=group_id, is_active=True).distinct()


class PersonSerializer(serializers.Serializer):
    id = serializers.UUIDField()
    name = serializers.CharField(source="display_name")
    email = serializers.EmailField()


class MessageSerializer(serializers.ModelSerializer):
    author_name = serializers.SerializerMethodField()
    done_by_name = serializers.SerializerMethodField()
    mention_people = serializers.SerializerMethodField()
    reply_count = serializers.IntegerField(read_only=True, default=0)
    mentions = serializers.ListField(
        child=serializers.UUIDField(), write_only=True, required=False, max_length=50
    )

    class Meta:
        model = GroupMessage
        fields = [
            "id",
            "group",
            "parent",
            "body",
            "mentions",
            "mention_people",
            "everyone",
            "is_task",
            "due_date",
            "done_at",
            "done_by_name",
            "link",
            "author",
            "author_name",
            "reply_count",
            "created_at",
            "edited_at",
        ]
        read_only_fields = ["author", "done_at", "edited_at"]

    def get_author_name(self, m):
        return m.author.display_name if m.author else "(removed user)"

    def get_done_by_name(self, m):
        return m.done_by.display_name if m.done_by else ""

    def get_mention_people(self, m):
        return [{"id": str(u.id), "name": u.display_name} for u in m.mentions.all()]

    def validate_body(self, v):
        v = v.strip()
        if not v:
            raise ValidationError("Write something.")
        if len(v) > 10000:
            raise ValidationError("At most 10 000 characters.")
        return v

    def validate_link(self, v):
        if v and (not v.startswith("/") or v.startswith("//")):
            raise ValidationError("A path inside the app, e.g. /eln/…")
        return v

    def validate(self, data):
        group = data.get("group") or getattr(self.instance, "group", None)
        parent = data.get("parent")
        if parent is not None and parent.group_id != group.id:
            raise ValidationError({"parent": "The reply must be in the same group."})
        if parent is not None and parent.parent_id:
            data["parent"] = parent.parent  # one level of replies
        ids = data.get("mentions")
        if ids is not None:
            people = list(group_members(group.id).filter(id__in=ids))
            if len(people) != len(set(ids)):
                raise ValidationError({"mentions": "Only members of this group can be mentioned."})
            data["mentions"] = people
        if data.get("is_task") and not (data.get("mentions") or data.get("everyone")):
            raise ValidationError({"is_task": "Mention who should do the task (or @all)."})
        return data


class MessageViewSet(
    mixins.ListModelMixin,
    mixins.CreateModelMixin,
    mixins.UpdateModelMixin,
    mixins.DestroyModelMixin,
    viewsets.GenericViewSet,
):
    """GET ?group=<id> the board (top-level messages, newest first; ?parent=<id> a thread);
    ?tasks=mine open tasks for me in every group. Viewers read, members write."""

    serializer_class = MessageSerializer

    def get_queryset(self):
        u = self.request.user
        qs = GroupMessage.objects.select_related("author", "done_by").prefetch_related("mentions")
        if not u.is_staff:
            qs = qs.filter(group__in=group_ids_with_role(u, Role.VIEWER))
        p = self.request.query_params
        if self.action != "list":
            return qs
        if p.get("tasks") == "mine":
            return (
                qs.filter(is_task=True, done_at__isnull=True)
                .filter(Q(mentions=u) | Q(everyone=True))
                .distinct()
            )
        if p.get("parent"):
            return qs.filter(parent=p["parent"]).order_by("created_at")
        if p.get("group"):
            qs = qs.filter(group=p["group"])
        if p.get("q"):
            qs = qs.filter(body__icontains=p["q"])
        if p.get("open_tasks") in ("1", "true"):
            qs = qs.filter(is_task=True, done_at__isnull=True)
        return qs.filter(parent__isnull=True).annotate(reply_count=Count("replies"))

    def _check_member(self, group):
        r = _role(self.request.user, group.id)
        if r is None or ROLE_RANK[Role(r)] < ROLE_RANK[Role.MEMBER]:
            raise PermissionDenied("Only members of this group can write here.")

    def perform_create(self, serializer):
        group = serializer.validated_data["group"]
        self._check_member(group)
        m = serializer.save(author=self.request.user)
        self._notify(m)

    def perform_update(self, serializer):
        m = serializer.instance
        if m.author_id != self.request.user.id:
            raise PermissionDenied("Only the author can edit a message.")
        if "group" in serializer.validated_data and serializer.validated_data["group"] != m.group:
            raise ValidationError({"group": "A message cannot move to another group."})
        before = set(m.mentions.values_list("id", flat=True))
        m = serializer.save(edited_at=timezone.now())
        new = [u for u in m.mentions.all() if u.id not in before]
        self._notify(m, only=new)

    def perform_destroy(self, instance):
        u = self.request.user
        r = _role(u, instance.group_id)
        if instance.author_id != u.id and r not in (Role.ADMIN, Role.PI):
            raise PermissionDenied("Only the author or the group's PI/admin can delete it.")
        instance.delete()

    def _notify(self, m, only=None):
        url = f"/messages?group={m.group_id}&m={m.parent_id or m.id}"
        who = m.author.display_name if m.author else "Someone"
        snippet = m.body if len(m.body) < 140 else m.body[:137] + "…"
        if only is not None:
            people = only
        elif m.everyone:
            people = list(group_members(m.group_id))
        else:
            people = list(m.mentions.all())
            if m.parent_id and m.parent.author and m.parent.author_id != m.author_id:
                people.append(m.parent.author)  # replies tell the thread's author
        people = [p for p in people if p.id != m.author_id]
        if not people:
            return
        kind = "task" if m.is_task else "mention"
        title = (
            f"{who} gave you a task in {m.group.name}"
            if m.is_task
            else f"{who} mentioned you in {m.group.name}"
        )
        notify(people, kind, title, snippet, url)

    @action(detail=True, methods=["post"])
    def done(self, request, pk=None):
        """Tick a task off (or undo with {"done": false}): the people it names, the author and
        the group's PI/admin may."""
        m = self.get_object()
        if not m.is_task:
            raise ValidationError("This message is not a task.")
        u = request.user
        allowed = (
            m.author_id == u.id
            or m.everyone
            and _role(u, m.group_id) is not None
            or m.mentions.filter(id=u.id).exists()
            or _role(u, m.group_id) in (Role.ADMIN, Role.PI)
        )
        if not allowed:
            raise PermissionDenied("Only the people on the task can tick it off.")
        if request.data.get("done", True) in (False, "false", 0, "0"):
            m.done_at, m.done_by = None, None
        else:
            m.done_at, m.done_by = timezone.now(), u
            if m.author and m.author_id != u.id:
                notify(
                    m.author,
                    "task_done",
                    f"{u.display_name} finished a task",
                    m.body[:140],
                    f"/messages?group={m.group_id}&m={m.id}",
                    email=False,
                )
        m.save(update_fields=["done_at", "done_by", "updated_at"])
        return Response(self.get_serializer(m).data)

    @action(detail=False, methods=["get"])
    def people(self, request):
        """Members of a group, for @mention suggestions."""
        gid = request.query_params.get("group")
        if not gid or (not request.user.is_staff and _role(request.user, gid) is None):
            raise PermissionDenied("Not a member of this group.")
        return Response(PersonSerializer(group_members(gid), many=True).data)
