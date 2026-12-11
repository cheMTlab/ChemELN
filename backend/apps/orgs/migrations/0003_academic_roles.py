"""Group roles become academic roles (docs/project-organizer.md §1.4).

member → phd, viewer → student, admin → it, pi → pi. Nobody gains access: students see only
the projects a PI assigns them, and former group admins (now IT technicians) see no research
data. Check `manage.py roles_report` before deploying.
"""

from django.db import migrations, models

FORWARD = {"pi": "pi", "member": "phd", "viewer": "student", "admin": "it"}
BACKWARD = {
    "pi": "pi",
    "postdoc": "member",
    "phd": "member",
    "student": "member",
    "technician": "viewer",
    "it": "admin",
}


def _remap(mapping):
    def run(apps, schema_editor):
        Membership = apps.get_model("orgs", "Membership")
        for old, new in mapping.items():
            if old != new:
                Membership.objects.filter(role=old).update(role=new)

    return run


class Migration(migrations.Migration):
    dependencies = [("orgs", "0002_researchgroup_contact_email_and_more")]

    operations = [
        migrations.AlterField(
            model_name="membership",
            name="role",
            field=models.CharField(
                choices=[
                    ("pi", "PI"),
                    ("postdoc", "PostDoc"),
                    ("phd", "PhD student"),
                    ("student", "Student"),
                    ("technician", "Technician"),
                    ("it", "IT technician"),
                ],
                default="phd",
                max_length=10,
            ),
        ),
        migrations.RunPython(_remap(FORWARD), _remap(BACKWARD)),
    ]
