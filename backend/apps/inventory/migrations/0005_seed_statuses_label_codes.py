"""Built-in bottle statuses, and a label code (C07-12) for every bottle that has none."""

import re

from django.db import migrations

STATUSES = [
    # key, label, colour, user can pick, counts as stock
    ("available", "Available", "teal", True, True),
    ("almost_finished_auto", "Almost finished (automatic)", "orange", False, True),
    ("almost_finished", "Almost finished (by user)", "yellow", True, True),
    ("in_use", "In use by", "blue", True, True),
    ("finished", "Finished", "red", True, False),
    ("borrowed", "Borrowed / checked out", "grape", True, True),
    ("missing", "Missing", "gray", True, False),
    ("disposed", "Disposed", "dark", True, False),
    ("empty", "Empty (older records)", "red", False, False),
]


def carbons(formula: str) -> int:
    return sum(int(m.group(1) or 1) for m in re.finditer(r"C(?![a-z])(\d*)", formula or ""))


def forward(apps, schema_editor):
    StatusOption = apps.get_model("inventory", "StatusOption")
    for i, (key, label, color, pick, stock) in enumerate(STATUSES):
        StatusOption.objects.update_or_create(
            key=key,
            defaults=dict(label=label, color=color, position=i, is_system=True,
                          user_selectable=pick, counts_as_stock=stock),
        )
    Container = apps.get_model("inventory", "Container")
    counters: dict[tuple, int] = {}
    for c in Container.objects.filter(label_code="").select_related("compound").order_by("created_at"):
        n = carbons(c.compound.formula)
        key = (c.group_id, n)
        if key not in counters:
            prefix = f"C{n:02d}-"
            used = [
                int(x[len(prefix):])
                for x in Container.objects.filter(group_id=c.group_id, label_code__startswith=prefix)
                .values_list("label_code", flat=True)
                if x[len(prefix):].isdigit()
            ]
            counters[key] = max(used, default=0)
        counters[key] += 1
        Container.objects.filter(pk=c.pk).update(label_code=f"C{n:02d}-{counters[key]}")


class Migration(migrations.Migration):
    dependencies = [("inventory", "0004_statusoption_container_auto_note_and_more")]
    operations = [migrations.RunPython(forward, migrations.RunPython.noop)]
