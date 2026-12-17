"""Data for the abspace lab book.

- statuses: planned → draft, failed → completed with outcome "failed" (in_progress and
  completed stay);
- archived lab books get archived_at, owner_name is filled from the owner;
- lab-book codes become unique (case-insensitive): a duplicate gets a number appended;
- procedure and notes (observations) of unsigned experiments: Markdown/plain text becomes
  paragraphs of the sanitised rich text. Signed experiments keep their text as it was signed
  (their content hash must not change).
"""

import html
import re

from django.db import migrations, models
from django.db.models.functions import Upper


def _to_html(text: str) -> str:
    if not text or not text.strip():
        return ""
    if re.search(r"</?(p|div|br|ul|ol|li|strong|em|h[1-6]|table)\b", text, re.I):
        from apps.eln.rich_text import clean_rich_text

        try:
            return clean_rich_text(text) or ""
        except ValueError:
            return text
    text = text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")
    return "".join(
        "<p>" + "<br>".join(html.escape(line, quote=False) for line in para.split("\n")) + "</p>"
        for para in re.split(r"\n[ \t]*\n", text)
    )


def forwards(apps, schema_editor):
    Experiment = apps.get_model("eln", "Experiment")
    Notebook = apps.get_model("eln", "Notebook")
    Experiment.objects.filter(status="planned").update(status="draft")
    Experiment.objects.filter(status="failed").update(status="completed", outcome="failed")
    for nb in Notebook.objects.select_related("owner"):
        changed = []
        if not nb.is_active and nb.archived_at is None:
            nb.archived_at = nb.updated_at
            changed.append("archived_at")
        if nb.owner_id and not nb.owner_name:
            nb.owner_name = (f"{nb.owner.first_name} {nb.owner.last_name}".strip())[:100]
            changed.append("owner_name")
        up = (nb.prefix or "").upper()
        if nb.prefix != up:
            nb.prefix = up
            changed.append("prefix")
        if changed:
            nb.save(update_fields=changed)
    seen = set()
    for nb in Notebook.objects.order_by("created_at"):
        code = nb.prefix
        if code in seen:
            n = 2
            while f"{code}{n}" in seen or Notebook.objects.filter(prefix=f"{code}{n}").exists():
                n += 1
            nb.prefix = f"{code}{n}"
            nb.save(update_fields=["prefix"])
        seen.add(nb.prefix)
    for e in Experiment.objects.filter(signed_at__isnull=True).only(
        "id", "procedure", "observations"
    ):
        proc, obs = _to_html(e.procedure), _to_html(e.observations)
        if proc != e.procedure or obs != e.observations:
            Experiment.objects.filter(pk=e.pk).update(procedure=proc, observations=obs)


def backwards(apps, schema_editor):
    Experiment = apps.get_model("eln", "Experiment")
    Experiment.objects.filter(status="draft").update(status="planned")
    Experiment.objects.filter(status="completed", outcome="failed").update(status="failed")
    Experiment.objects.filter(status="discarded").update(status="failed")


class Migration(migrations.Migration):
    dependencies = [("eln", "0010_abspace_labbook")]

    operations = [
        migrations.RunPython(forwards, backwards),
        migrations.AddConstraint(
            model_name="notebook",
            constraint=models.UniqueConstraint(Upper("prefix"), name="uniq_notebook_code"),
        ),
    ]
