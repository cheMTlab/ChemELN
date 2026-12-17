"""The project of an experiment is only a Project Organizer project (the `project` FK).

The free-text `project_name` of the abspace port goes away. Before it does, every name is
matched (case-insensitively, spaces trimmed) to a project of the experiment's research group:
- a match links the experiment to that project (when it has none yet);
- no match (or a different project already linked): the experiment keeps the old text as a
  tag "Project: <name>" (tags are searchable and not part of the signed content).

A new `exploratory` flag marks test reactions for an idea that has no project yet.
"""

from django.db import migrations, models

TAG_PREFIX = "Project: "


def forwards(apps, schema_editor):
    Experiment = apps.get_model("eln", "Experiment")
    Project = apps.get_model("eln", "Project")
    projects: dict = {}
    for p in Project.objects.all().only("id", "group_id", "name"):
        projects.setdefault((p.group_id, p.name.strip().lower()), p.id)
    rows = (
        Experiment.objects.exclude(project_name="")
        .only("id", "group_id", "project_id", "project_name", "tags")
        .iterator()
    )
    for exp in rows:
        name = (exp.project_name or "").strip()
        if not name:
            continue
        match = projects.get((exp.group_id, name.lower()))
        changes = {}
        if exp.project_id is None and match is not None:
            changes["project_id"] = match
        elif exp.project_id is None or exp.project_id != match:
            tag = f"{TAG_PREFIX}{name}"[:200]
            tags = list(exp.tags or [])
            if tag not in tags:
                changes["tags"] = [*tags, tag]
        if changes:
            Experiment.objects.filter(pk=exp.pk).update(**changes)


def backwards(apps, schema_editor):
    Experiment = apps.get_model("eln", "Experiment")
    for exp in Experiment.objects.filter(project__isnull=False).select_related("project"):
        Experiment.objects.filter(pk=exp.pk).update(project_name=exp.project.name[:200])


class Migration(migrations.Migration):
    dependencies = [
        ("eln", "0013_analyses"),
    ]

    operations = [
        migrations.AddField(
            model_name="experiment",
            name="exploratory",
            field=models.BooleanField(
                default=False, help_text="Exploratory (idea test, no project yet)"
            ),
        ),
        migrations.AddField(
            model_name="historicalexperiment",
            name="exploratory",
            field=models.BooleanField(
                default=False, help_text="Exploratory (idea test, no project yet)"
            ),
        ),
        migrations.RunPython(forwards, backwards),
        # the column goes in 0015: on PostgreSQL a table whose rows were just updated (with
        # pending deferred FK checks) cannot be altered in the same transaction
    ]
