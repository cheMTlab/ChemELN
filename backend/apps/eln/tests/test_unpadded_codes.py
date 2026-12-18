"""Codes are AA-9 again (no zero padding); the migration rewrites AA-009 without collisions."""

import importlib

import pytest

from apps.eln.models import Experiment, Notebook, SynthesisCode, next_code_for_prefix

pytestmark = pytest.mark.django_db

migration = importlib.import_module("apps.eln.migrations.0017_unpadded_codes")


def test_new_codes_are_not_padded(group, make_user):
    owner = make_user("np@example.org")
    nb = Notebook.objects.create(group=group, owner=owner, prefix="NP", title="NP")
    assert next_code_for_prefix("NP") == "NP-1"
    Experiment.objects.create(code="NP-009", group=group, notebook=nb, owner=owner)
    assert next_code_for_prefix("NP") == "NP-10"  # old padded codes still count


def test_migration_unpads_without_collisions(group, make_user):
    from django.apps import apps

    owner = make_user("mig@example.org")
    nb = Notebook.objects.create(group=group, owner=owner, prefix="AA", title="AA")

    def make(code):
        return Experiment.objects.create(code=code, group=group, notebook=nb, owner=owner)

    padded = make("AA-009")
    clash = make("AA-012")
    make("AA-12")  # an unpadded code already holds 12: AA-012 keeps its padding
    odd = make("AA-007b")  # suffixed codes are left alone
    big = make("AA-1000")
    SynthesisCode.objects.create(code="AA-009-1", experiment=padded, sequence=1)
    SynthesisCode.objects.create(code="AA-009-2", experiment=padded, sequence=2)

    migration.forwards(apps, None)

    codes = {e.pk: e.code for e in Experiment.objects.all()}
    assert codes[padded.pk] == "AA-9"
    assert codes[clash.pk] == "AA-012"
    assert codes[odd.pk] == "AA-007b"
    assert codes[big.pk] == "AA-1000"
    assert sorted(SynthesisCode.objects.values_list("code", flat=True)) == ["AA-9-1", "AA-9-2"]
    migration.forwards(apps, None)  # running it again changes nothing
    assert Experiment.objects.get(pk=padded.pk).code == "AA-9"
