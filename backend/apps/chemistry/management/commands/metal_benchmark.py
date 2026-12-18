"""python manage.py metal_benchmark [--no-reference] [--only NAME] [--write docs/metal-complexes.md]"""  # noqa: E501

from pathlib import Path

from django.core.management.base import BaseCommand

from apps.chemistry import metal_benchmark

MARK = "<!-- benchmark table -->"


class Command(BaseCommand):
    help = "Metal complexes: 2D reading and 3D build, before and after, against GFN2-xTB."

    def add_arguments(self, parser):
        parser.add_argument(
            "--no-reference", action="store_true", help="skip the GFN2-xTB references"
        )
        parser.add_argument("--only", default="", help="only complexes whose name contains this")
        parser.add_argument("--write", default="", help="put the table into this markdown file")
        parser.add_argument("--json", default="", help="save the raw rows as JSON")

    def handle(self, *args, **opts):
        rows = metal_benchmark.run(
            reference=not opts["no_reference"], only=opts["only"], log=self.stdout.write
        )
        table = metal_benchmark.markdown(rows)
        if opts["json"]:
            import json

            Path(opts["json"]).write_text(json.dumps(rows, indent=1, default=str), encoding="utf-8")
        if opts["write"]:
            path = Path(opts["write"])
            text = path.read_text(encoding="utf-8")
            head, _, rest = text.partition(MARK)
            _, _, tail = rest.partition(MARK)
            path.write_text(f"{head}{MARK}\n{table}{MARK}{tail}", encoding="utf-8")
        self.stdout.write(table)
