"""The free-text project of the abspace port is gone (its values were moved in 0014)."""

from django.db import migrations


class Migration(migrations.Migration):
    dependencies = [
        ("eln", "0014_project_fk_only"),
    ]

    operations = [
        migrations.RemoveField(model_name="experiment", name="project_name"),
        migrations.RemoveField(model_name="historicalexperiment", name="project_name"),
    ]
