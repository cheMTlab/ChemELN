"""The move to academic roles keeps or narrows access, never widens it."""

import importlib

import pytest
from django.apps import apps as django_apps

from apps.orgs.models import Membership

pytestmark = pytest.mark.django_db

mig = importlib.import_module("apps.orgs.migrations.0003_academic_roles")


def test_old_roles_map_to_academic_roles(make_user, group):
    old = {"pi": "pi", "member": "phd", "viewer": "student", "admin": "it"}
    made = {}
    for i, role in enumerate(old):
        m = Membership.objects.create(user=make_user(f"u{i}@example.org"), group=group)
        Membership.objects.filter(pk=m.pk).update(role=role)  # as stored before the change
        made[role] = m.pk
    mig._remap(mig.FORWARD)(django_apps, None)
    for role, pk in made.items():
        assert Membership.objects.get(pk=pk).role == old[role]
    # and back (students go back to plain members)
    mig._remap(mig.BACKWARD)(django_apps, None)
    back = {role: Membership.objects.get(pk=pk).role for role, pk in made.items()}
    assert back == {"pi": "pi", "member": "member", "viewer": "member", "admin": "admin"}
