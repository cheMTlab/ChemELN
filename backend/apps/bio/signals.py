"""Automatic plasmid tracking events (registered, derived, prep made, transformed, sequenced)."""

from datetime import date

from django.db.models.signals import m2m_changed, post_save, pre_save
from django.dispatch import receiver

from .models import BioSample, Plasmid, PlasmidEvent, PlasmidEventKind, Strain


@receiver(pre_save, sender=Plasmid)
def _remember_verified(sender, instance, **kwargs):
    if instance.pk:
        old = Plasmid.objects.filter(pk=instance.pk).values_list("verified", flat=True).first()
        instance._was_verified = bool(old)


@receiver(post_save, sender=Plasmid)
def _plasmid_saved(sender, instance, created, **kwargs):
    if created:
        if instance.parent_id:
            PlasmidEvent.objects.create(
                plasmid=instance,
                kind=PlasmidEventKind.DERIVED,
                date=date.today(),
                user=instance.created_by,
                note=f"Derived from {instance.parent.code} {instance.parent.name}",
            )
        else:
            PlasmidEvent.objects.create(
                plasmid=instance,
                kind=PlasmidEventKind.CREATED,
                date=date.today(),
                user=instance.created_by,
                note=instance.source or "",
            )
    elif instance.verified and not getattr(instance, "_was_verified", True):
        PlasmidEvent.objects.create(
            plasmid=instance,
            kind=PlasmidEventKind.SEQUENCED,
            date=date.today(),
            note="Marked sequence-verified",
        )


@receiver(post_save, sender=BioSample)
def _sample_saved(sender, instance, created, **kwargs):
    if created and instance.plasmid_id:
        PlasmidEvent.objects.create(
            plasmid_id=instance.plasmid_id,
            kind=PlasmidEventKind.PREPPED,
            date=instance.prepared_on or date.today(),
            user=instance.prepared_by,
            sample=instance,
            note=f"{instance.get_kind_display()} {instance.barcode}",
        )


@receiver(m2m_changed, sender=Strain.plasmids.through)
def _strain_plasmids(sender, instance, action, pk_set, **kwargs):
    if action != "post_add" or not isinstance(instance, Strain):
        return
    for pid in pk_set or []:
        PlasmidEvent.objects.create(
            plasmid_id=pid,
            kind=PlasmidEventKind.TRANSFORMED,
            date=date.today(),
            user=instance.created_by,
            strain=instance,
            note=f"Into {instance.code} {instance.name}",
        )
