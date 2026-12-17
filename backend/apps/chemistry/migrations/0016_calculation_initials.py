from django.conf import settings
from django.db import migrations, models


def initials_for_existing(apps, schema_editor):
    """Every calculation so far gets its owner's initials, as they are now."""
    from apps.chemistry.numbering import backfill_initials

    app, model = settings.AUTH_USER_MODEL.split(".")
    backfill_initials(apps.get_model("chemistry", "ComputeJob"), apps.get_model(app, model))


class Migration(migrations.Migration):
    dependencies = [
        ("chemistry", "0015_compute_method"),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name="computejob",
            name="initials",
            field=models.CharField(blank=True, max_length=6),
        ),
        migrations.RunPython(initials_for_existing, migrations.RunPython.noop),
    ]
