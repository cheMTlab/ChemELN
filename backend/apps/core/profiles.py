"""What each set-up profile changes. The distributor (root) picks the profile; administrators
can still change the individual settings afterwards (e.g. the order auto-approval limit).

    profile          groups   approvals          lab maps  messages  partner network  witness
    single_user      1        none (self)        off       off       off              optional
    group            1        PI approves        on        on        on               optional
    university       many     PI / approver      on        on        on               optional
    small_company    1-3      approver           on        on        off              required
    medium_company   many     approver + budget  on        on        off              required
    large_company    many     approver + budget  on        on        off              required

"approvals none" means a submitted order is approved straight away (there is nobody else to ask).
"witness required" is shown as a reminder on signed experiments and counted on the dashboard
(companies usually need a second signature for IP and audits).
"""

from __future__ import annotations

FEATURES: dict[str, dict[str, bool]] = {
    "single_user": {
        "messages": False,
        "lab_maps": False,
        "partner_network": False,
        "order_approval": False,
        "witness_required": False,
        "multi_group": False,
    },
    "group": {
        "messages": True,
        "lab_maps": True,
        "partner_network": True,
        "order_approval": True,
        "witness_required": False,
        "multi_group": False,
    },
    "university": {
        "messages": True,
        "lab_maps": True,
        "partner_network": True,
        "order_approval": True,
        "witness_required": False,
        "multi_group": True,
    },
    "small_company": {
        "messages": True,
        "lab_maps": True,
        "partner_network": False,
        "order_approval": True,
        "witness_required": True,
        "multi_group": False,
    },
    "medium_company": {
        "messages": True,
        "lab_maps": True,
        "partner_network": False,
        "order_approval": True,
        "witness_required": True,
        "multi_group": True,
    },
    "large_company": {
        "messages": True,
        "lab_maps": True,
        "partner_network": False,
        "order_approval": True,
        "witness_required": True,
        "multi_group": True,
    },
}

SUMMARY = {
    "single_user": "One person: no approvals (orders are approved on submit), no messages, "
    "lab maps or partner network.",
    "group": "One academic group: the PI approves orders; messages and lab maps on.",
    "university": "Many groups and departments: per-group privacy, approvers per group, "
    "partner network for sharing chemicals between institutions.",
    "small_company": "Up to 10 people: approvals, a witness for every signed experiment, "
    "no partner network.",
    "medium_company": "Up to 50 people: several teams, approvals with budgets, witnesses "
    "required, no partner network.",
    "large_company": "More than 50 people: as medium, plus central purchasing and safety "
    "officers are expected.",
}


def features(profile: str) -> dict[str, bool]:
    return FEATURES.get(profile, FEATURES["group"])


def current() -> dict[str, bool]:
    from .models import SiteSettings

    return features(SiteSettings.get().setup_profile)
