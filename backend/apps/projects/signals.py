"""Ideas, tasks and the characterisation register follow the experiments, campaigns,
calculations and files they are about."""

import logging

from django.db import transaction
from django.db.models.signals import post_save
from django.dispatch import receiver

from apps.chemistry.models import ComputeJob
from apps.eln.models import Attachment, ComponentRole, Experiment, ReactionComponent
from apps.screening.models import Campaign

from . import integration

log = logging.getLogger(__name__)


def _quietly(what, fn, *args) -> None:
    """The Organizer follows the lab book; a problem on its side never blocks a save there."""
    try:
        with transaction.atomic():
            fn(*args)
    except Exception:  # noqa: BLE001 - logged, the lab book's save goes on
        log.exception("project organizer: %s failed", what)


@receiver(post_save, sender=Experiment)
def _experiment(sender, instance, created, **kwargs):
    if not created:
        integration.experiment_changed(instance)


@receiver(post_save, sender=Campaign)
def _campaign(sender, instance, created, **kwargs):
    if not created:
        integration.campaign_changed(instance)


@receiver(post_save, sender=ComputeJob)
def _compute_job(sender, instance, created, **kwargs):
    if not created and instance.status in ("done", "failed"):
        integration.compute_job_changed(instance)


@receiver(post_save, sender=Attachment)
def _attachment(sender, instance, created, **kwargs):
    if created and instance.experiment_id:
        integration.attachment_added(instance)
        from .chardata import fill_from_file

        _quietly("linking a data file", fill_from_file, instance)


@receiver(post_save, sender=ReactionComponent)
def _product(sender, instance, created, **kwargs):
    if instance.role != ComponentRole.PRODUCT or kwargs.get("raw"):
        return
    from .chardata import requests_answered
    from .compounds import register_product

    if instance.experiment.project_id:
        _quietly("adding a product to the register", register_product, instance)
    _quietly("closing answered requests", requests_answered, instance)
