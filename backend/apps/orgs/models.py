"""Institution → Department → Research group, with per-group roles.

Instance administrators are Django staff users. Everything else is decided by the user's
role in a research group: pi, postdoc, phd, student, technician or it.
"""

from django.conf import settings
from django.db import models

from apps.core.models import BaseModel


class Institution(BaseModel):
    name = models.CharField(max_length=255, unique=True)
    short_name = models.CharField(max_length=50, blank=True)
    ror_id = models.URLField(
        "ROR ID", blank=True, help_text="Research Organization Registry, e.g. https://ror.org/..."
    )
    country = models.CharField(max_length=2, blank=True, help_text="ISO 3166-1 alpha-2")

    class Meta:
        ordering = ["name"]

    def __str__(self) -> str:
        return self.short_name or self.name


class Department(BaseModel):
    institution = models.ForeignKey(
        Institution, on_delete=models.PROTECT, related_name="departments"
    )
    name = models.CharField(max_length=255)

    class Meta:
        ordering = ["institution__name", "name"]
        constraints = [
            models.UniqueConstraint(fields=["institution", "name"], name="uniq_department_name")
        ]

    def __str__(self) -> str:
        return f"{self.name} ({self.institution})"


class ResearchGroup(BaseModel):
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="groups")
    name = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    share_with_partners = models.BooleanField(
        default=False,
        help_text=(
            "Let partner institutions see which chemicals this group has (no locations or barcodes)"
        ),
    )
    contact_email = models.EmailField(
        blank=True, help_text="Shown to partners for sharing requests"
    )
    members = models.ManyToManyField(
        settings.AUTH_USER_MODEL, through="Membership", related_name="research_groups"
    )

    class Meta:
        ordering = ["name"]
        constraints = [
            models.UniqueConstraint(fields=["department", "name"], name="uniq_group_name")
        ]

    def __str__(self) -> str:
        return self.name


class Role(models.TextChoices):
    """What a person is in a research group. The permission each role gives is decided by the
    named predicates in `apps.orgs.permissions` (never by comparing roles), see
    docs/project-organizer.md §1. Instance administrators (developers) are Django staff, not
    a group role."""

    PI = "pi", "PI"
    POSTDOC = "postdoc", "PostDoc"
    PHD = "phd", "PhD student"
    STUDENT = "student", "Student"
    TECHNICIAN = "technician", "Technician"
    IT = "it", "IT technician"


# Read every research record of the group (lab books, campaigns, bio, calculations).
RESEARCH_READERS = frozenset({Role.PI, Role.POSTDOC, Role.PHD})
# Create their own records in the group (experiments, bio records, use of the inventory).
# Students are further limited to their own projects.
CONTRIBUTORS = frozenset({Role.PI, Role.POSTDOC, Role.PHD, Role.STUDENT})
# See and use the group's chemicals and orders.
INVENTORY_USERS = frozenset(CONTRIBUTORS | {Role.TECHNICIAN})
# Add, change and remove the group's members.
MEMBER_MANAGERS = frozenset({Role.PI, Role.IT})


class Membership(BaseModel):
    user = models.ForeignKey(
        settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="memberships"
    )
    group = models.ForeignKey(ResearchGroup, on_delete=models.CASCADE, related_name="memberships")
    role = models.CharField(max_length=10, choices=Role.choices, default=Role.PHD)

    class Meta:
        ordering = ["group__name", "user__email"]
        constraints = [models.UniqueConstraint(fields=["user", "group"], name="uniq_membership")]

    def __str__(self) -> str:
        return f"{self.user} in {self.group} ({self.role})"
