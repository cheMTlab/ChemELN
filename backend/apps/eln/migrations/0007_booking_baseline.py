"""Automatic booking starts now: rows that already name a bottle are recorded as booked with
their current amount, without touching the stock (otherwise editing an old entry would suddenly
deduct it). From here on every change books the difference."""

from decimal import Decimal

from django.db import migrations


def forward(apps, schema_editor):
    from apps.inventory.booking import _to_bottle, component_need

    RC = apps.get_model("eln", "ReactionComponent")
    for c in RC.objects.filter(container__isnull=False).select_related("container__compound"):
        need = component_need(c)
        amount = _to_bottle(need[0], need[1], c.container, c.density) if need else None
        RC.objects.filter(pk=c.pk).update(
            booked_amount=amount if amount is not None else Decimal(0),
            booked_container=c.container,
        )


class Migration(migrations.Migration):
    dependencies = [
        ("eln", "0006_reactioncomponent_booked_amount_and_more"),
        ("inventory", "0005_seed_statuses_label_codes"),
    ]
    operations = [migrations.RunPython(forward, migrations.RunPython.noop)]
