"""Experiment codes go back to AA-9 (no zero padding): AA-009 becomes AA-9, and its product
codes AA-009-1 become AA-9-1. A code whose unpadded form is already taken keeps its padding."""

import re

from django.db import migrations, models

PADDED = re.compile(r"^(?P<prefix>.+)-(?P<number>0\d+)$")


def unpad(code: str) -> str | None:
    m = PADDED.match(code or "")
    if not m:
        return None
    return f"{m['prefix']}-{int(m['number'])}"


def forwards(apps, schema_editor):
    Experiment = apps.get_model("eln", "Experiment")
    SynthesisCode = apps.get_model("eln", "SynthesisCode")
    taken = {c.lower() for c in Experiment.objects.values_list("code", flat=True)}
    product_codes = {c.lower() for c in SynthesisCode.objects.values_list("code", flat=True)}
    for exp in Experiment.objects.order_by("created_at").only("id", "code"):
        new = unpad(exp.code)
        if not new or new.lower() in taken:
            continue
        old = exp.code
        taken.discard(old.lower())
        taken.add(new.lower())
        Experiment.objects.filter(pk=exp.pk).update(code=new)
        for sc in SynthesisCode.objects.filter(code__istartswith=f"{old}-"):
            renamed = new + sc.code[len(old) :]
            if renamed.lower() in product_codes:
                continue
            product_codes.discard(sc.code.lower())
            product_codes.add(renamed.lower())
            SynthesisCode.objects.filter(pk=sc.pk).update(code=renamed)


class Migration(migrations.Migration):
    dependencies = [("eln", "0016_project_closed")]

    operations = [
        migrations.AlterField(
            model_name="notebook",
            name="prefix",
            field=models.CharField(
                help_text="Code prefix of entries, e.g. MR → MR-1", max_length=64
            ),
        ),
        migrations.RunPython(forwards, migrations.RunPython.noop),
    ]
