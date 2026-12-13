"""Screening ideas and tasks, and the Screening kind for groups that already have kinds."""

from django.db import migrations, models
import django.db.models.deletion

SCREENING = (
    "Screening",
    4,
    "screen, hte, high-throughput, high throughput, doe, design of experiments, conditions",
    True,
    90,
)


def add_kind(apps, schema_editor):
    ActivityKind = apps.get_model("projects", "ActivityKind")
    groups = (
        ActivityKind.objects.filter(user__isnull=True)
        .values_list("group_id", flat=True)
        .distinct()
    )
    name, hours, keys, passive, minutes = SCREENING
    for gid in groups:
        if ActivityKind.objects.filter(group_id=gid, user__isnull=True, name=name).exists():
            continue
        synthesis = ActivityKind.objects.filter(
            group_id=gid, user__isnull=True, name="Synthesis"
        ).first()
        ActivityKind.objects.create(
            group_id=gid,
            name=name,
            default_hours=hours,
            keywords=keys,
            is_passive=passive,
            active_minutes=minutes,
            position=(synthesis.position + 1) if synthesis else 1,
        )


class Migration(migrations.Migration):
    dependencies = [
        ("projects", "0008_project_log"),
        ("screening", "0004_run_booked"),
    ]

    operations = [
        migrations.AlterField(
            model_name="idea",
            name="kind",
            field=models.CharField(
                choices=[
                    ("synthesis", "Synthesis"),
                    ("screening", "Screening"),
                    ("computational", "Computational"),
                    ("characterisation", "Characterisation"),
                    ("analysis", "Analysis"),
                    ("literature", "Literature"),
                    ("other", "Other"),
                ],
                default="synthesis",
                max_length=20,
            ),
        ),
        migrations.AlterField(
            model_name="historicalidea",
            name="kind",
            field=models.CharField(
                choices=[
                    ("synthesis", "Synthesis"),
                    ("screening", "Screening"),
                    ("computational", "Computational"),
                    ("characterisation", "Characterisation"),
                    ("analysis", "Analysis"),
                    ("literature", "Literature"),
                    ("other", "Other"),
                ],
                default="synthesis",
                max_length=20,
            ),
        ),
        migrations.AddField(
            model_name="task",
            name="campaign",
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=django.db.models.deletion.SET_NULL,
                related_name="tasks",
                to="screening.campaign",
            ),
        ),
        migrations.AddField(
            model_name="historicaltask",
            name="campaign",
            field=models.ForeignKey(
                blank=True,
                db_constraint=False,
                null=True,
                on_delete=django.db.models.deletion.DO_NOTHING,
                related_name="+",
                to="screening.campaign",
            ),
        ),
        migrations.RunPython(add_kind, migrations.RunPython.noop),
    ]
