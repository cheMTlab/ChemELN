"""Campaigns for a quick test: the title may be empty (the API fills a default) and an
`exploratory` flag marks screenings of an idea that has no project yet."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("screening", "0004_run_booked"),
    ]

    operations = [
        migrations.AlterField(
            model_name="campaign",
            name="title",
            field=models.CharField(blank=True, max_length=255),
        ),
        migrations.AlterField(
            model_name="historicalcampaign",
            name="title",
            field=models.CharField(blank=True, max_length=255),
        ),
        migrations.AddField(
            model_name="campaign",
            name="exploratory",
            field=models.BooleanField(
                default=False, help_text="Exploratory (idea test, no project yet)"
            ),
        ),
        migrations.AddField(
            model_name="historicalcampaign",
            name="exploratory",
            field=models.BooleanField(
                default=False, help_text="Exploratory (idea test, no project yet)"
            ),
        ),
    ]
