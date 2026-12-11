"""List every group membership with its role, flagging the ones to check after the move to
academic roles (docs/project-organizer.md §1.4):

- `it` (former group admins): they no longer see research data; make them PI if they are the
  group's PI, or staff if they are developers;
- `phd` (former members): change PostDocs to `postdoc`;
- `student` (former viewers): assign them to a project, or change them to `technician`.
"""

from django.core.management.base import BaseCommand

from apps.orgs.models import Membership, Role

CHECK = {
    Role.IT: "former group admin: no research access now. PI? staff?",
    Role.PHD: "former member: PostDoc?",
    Role.STUDENT: "former viewer: assign a project, or technician?",
}


class Command(BaseCommand):
    help = "List group memberships and their roles, flagging those to review."

    def add_arguments(self, parser):
        parser.add_argument("--group", help="Only this group (name or id)")

    def handle(self, *args, **opts):
        from apps.projects.models import ProjectMember

        qs = Membership.objects.select_related("user", "group").order_by("group__name", "role")
        if g := opts.get("group"):
            qs = qs.filter(group__name=g) if not _is_uuid(g) else qs.filter(group_id=g)
        assigned = set(ProjectMember.objects.values_list("user_id", flat=True))
        current = None
        for m in qs:
            if m.group_id != current:
                current = m.group_id
                self.stdout.write(self.style.MIGRATE_HEADING(f"\n{m.group.name}"))
            note = CHECK.get(m.role, "")
            if m.role == Role.STUDENT and m.user_id in assigned:
                note = ""
            if m.user.is_staff:
                note = (note + " (staff: Admin anyway)").strip()
            line = f"  {m.get_role_display():<14} {m.user.email:<40} {note}"
            self.stdout.write(self.style.WARNING(line) if note else line)


def _is_uuid(v) -> bool:
    import uuid

    try:
        uuid.UUID(str(v))
        return True
    except ValueError:
        return False
