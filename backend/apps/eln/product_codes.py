"""Product (synthesis) codes {experiment code}-{n} (abspace §2.6, service.py:3045-3131)."""

from __future__ import annotations

import re

from django.db import IntegrityError, transaction

from apps.orgs.permissions import inventory_group_ids

from . import labbook, permissions
from .labbook import LabBookError
from .models import ComponentRole, Experiment, ReactionComponent, SynthesisCode

CODE_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_\-./]{0,63}$")


def _taken(code: str, exclude=None) -> bool:
    qs = SynthesisCode.objects.filter(code__iexact=code)
    if exclude is not None:
        qs = qs.exclude(pk=exclude)
    return qs.exists()


@transaction.atomic
def assign(user, component_id) -> SynthesisCode:
    comp = ReactionComponent.objects.filter(pk=component_id).select_related("experiment").first()
    if comp is None or not permissions.can_read_experiment(user, comp.experiment):
        raise LabBookError(404, "Product not found")
    exp = labbook.editable_experiment(user, comp.experiment_id)
    if comp.role != ComponentRole.PRODUCT:
        raise LabBookError(400, "A code can only be assigned to products")
    if SynthesisCode.objects.filter(component=comp).exists():
        raise LabBookError(409, f"{comp.name or 'This product'} already has a code")
    seq = max(exp.synthesis_codes.values_list("sequence", flat=True), default=0) + 1
    while _taken(f"{exp.code}-{seq}"):
        seq += 1
    code = f"{exp.code}-{seq}"
    try:
        with transaction.atomic():
            sc = SynthesisCode.objects.create(
                code=code, experiment=exp, sequence=seq, component=comp, user=user
            )
    except IntegrityError as e:
        raise LabBookError(409, f"Code {code} already belongs to another product") from e
    Experiment.objects.filter(pk=exp.pk).update(updated_at=sc.created_at)
    return sc


def _may_link_inventory(user, exp: Experiment) -> bool:
    return permissions.may_edit_author(user, exp.owner) or (
        user.is_staff or exp.group_id in inventory_group_ids(user)
    )


@transaction.atomic
def update(user, pk, data: dict) -> SynthesisCode:
    from apps.chemistry.models import Compound

    sc = SynthesisCode.objects.select_related("experiment").filter(pk=pk).first()
    if (
        sc is None
        or sc.experiment is None
        or not permissions.can_read_experiment(user, sc.experiment)
    ):
        raise LabBookError(404, "Code not found")
    exp = sc.experiment
    if "code" in data:
        if data["code"] is None:
            raise LabBookError(400, "The code cannot be empty")
        code = str(data["code"]).strip()
        if not CODE_RE.match(code):
            raise LabBookError(400, "Invalid code: letters, digits and - _ . / (e.g. ABS-185-1)")
    changes_code = "code" in data and code != sc.code
    changes_link = "compound" in data and str(data["compound"] or "") != str(sc.compound_id or "")
    may_edit = permissions.may_edit_author(user, exp.owner)
    if not changes_code and not changes_link and not (may_edit or _may_link_inventory(user, exp)):
        raise LabBookError(403, "You cannot change this product code")
    if changes_code:
        labbook.editable_experiment(user, exp.pk)
        if _taken(code, exclude=sc.pk):
            raise LabBookError(409, f"Code {code} already belongs to another product")
        sc.code = code
    if changes_link:
        if not _may_link_inventory(user, exp):
            raise LabBookError(403, "You cannot link this product to the inventory")
        cid = data["compound"]
        if cid:
            comp = Compound.objects.filter(pk=cid).first()
            if comp is None:
                raise LabBookError(400, f"Compound {cid} does not exist in the inventory")
            sc.compound = comp
        else:
            sc.compound = None
    try:
        with transaction.atomic():
            sc.save()
    except IntegrityError as e:
        raise LabBookError(409, f"Code {sc.code} already belongs to another product") from e
    return sc
