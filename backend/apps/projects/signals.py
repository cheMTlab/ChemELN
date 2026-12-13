"""Ideas and tasks follow the experiments, calculations and files they are about."""

from django.db.models.signals import post_save
from django.dispatch import receiver

from apps.chemistry.models import ComputeJob
from apps.eln.models import Attachment, Experiment

from . import integration


@receiver(post_save, sender=Experiment)
def _experiment(sender, instance, created, **kwargs):
    if not created:
        integration.experiment_changed(instance)


@receiver(post_save, sender=ComputeJob)
def _compute_job(sender, instance, created, **kwargs):
    if not created and instance.status in ("done", "failed"):
        integration.compute_job_changed(instance)


@receiver(post_save, sender=Attachment)
def _attachment(sender, instance, created, **kwargs):
    if created and instance.experiment_id:
        integration.attachment_added(instance)
