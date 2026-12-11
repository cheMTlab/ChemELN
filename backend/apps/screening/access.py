"""Who may read and change screening campaigns (docs/project-organizer.md §1).

PIs, PostDocs and PhDs read every campaign of their groups; students read their own and those
of their projects. A campaign is changed by its owner, the owner of its lab book, or the PI.
"""

from django.db.models import Q

from apps.orgs.permissions import is_pi, pi_group_ids, research_group_ids


def readable_campaigns(qs, user):
    if user.is_staff:
        return qs
    from apps.eln.permissions import my_project_ids

    return qs.filter(
        Q(group__in=research_group_ids(user))
        | Q(owner=user)
        | Q(notebook__owner=user)
        | Q(project__in=my_project_ids(user))
        | Q(group__in=pi_group_ids(user))
    )


def can_write_campaign(user, campaign) -> bool:
    if user.is_staff or campaign.owner_id == user.id or is_pi(user, campaign.group):
        return True
    if campaign.notebook_id:
        from apps.eln.permissions import can_write_notebook

        return can_write_notebook(user, campaign.notebook)
    return False
