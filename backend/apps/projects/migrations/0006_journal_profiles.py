"""Built-in journal profiles: characterisation data each journal asks for, for new and known
organic compounds. Read from each journal's official author guidelines on 2026-12-11
(source_url); see `notes` for what the rules cannot encode. Check them again before relying on
them: journals change their guidelines.

Where a journal states the HRMS tolerance in m/z units (JOC, OBC: 0.003), `hrms_mz` is used
instead of `hrms_ppm`. `identity_one_of` lists alternatives (e.g. HRMS, or elemental analysis,
or an X-ray structure)."""

import datetime

from django.db import migrations

CHECKED = datetime.date(2026, 12, 11)

PROFILES = [
    {
        "key": "acs_joc",
        "name": "The Journal of Organic Chemistry",
        "publisher": "ACS",
        "source_url": "https://researcher-resources.acs.org/publish/author_guidelines/pdf?coden=joceah",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c"],
                "identity_one_of": [["hrms"], ["ea"], ["xray"]],
                "hrms_mz": 0.003,
                "ea_percent": 0.4,
                "solid_needs_mp": True,
                "chiral_needs_alpha": True,
                "chiral_needs_ee": True,
                "spectra_copies": ["nmr_1h", "nmr_13c"],
            },
            "known": {"required": ["nmr_1h"], "needs_reference": True},
        },
        "notes": "HRMS within 0.003 m/z (below 1000 amu); HRMS does not document purity. "
        "Rotation when enough sample is available. Isomer ratios with chromatograms or "
        "spectra in the SI. No software suppression of impurity peaks. Known compounds made by "
        "literature methods: cite only.",
    },
    {
        "key": "acs_orglett",
        "name": "Organic Letters",
        "publisher": "ACS",
        "source_url": "https://researcher-resources.acs.org/publish/author_guidelines/pdf?coden=orlef7",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c", "ir"],
                "identity_one_of": [["hrms"], ["ea"], ["xray"]],
                "hrms_ppm": 5,
                "ea_percent": 0.4,
                "solid_needs_mp": True,
                "chiral_needs_alpha": True,
                "chiral_needs_ee": True,
                "spectra_copies": ["nmr_1h", "nmr_13c"],
            },
            "known": {"required": ["nmr_1h"], "needs_reference": True},
        },
        "notes": "Important IR absorptions for new compounds. Spectra copies for key "
        "transformations and final products, all compound peaks integrated. Known compounds by "
        "a new method: one of 1H, 13C, EA, GC/HPLC.",
    },
    {
        "key": "wiley_angew",
        "name": "Angewandte Chemie",
        "publisher": "Wiley-VCH",
        "source_url": "https://onlinelibrary.wiley.com/page/journal/15213773/homepage/notice-to-authors",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c"],
                "identity_one_of": [["ea"], ["hrms", "hplc"]],
                "hrms_ppm": 5,
                "solid_needs_mp": True,
                "chiral_needs_alpha": True,
                "chiral_needs_ee": True,
                "spectra_copies": ["nmr_1h", "nmr_13c"],
            },
            "known": {"required": ["nmr_1h", "nmr_13c", "hrms"], "needs_reference": True},
        },
        "notes": "Notice to Authors version 10/26. Elemental analysis preferred; HRMS (5 ppm) "
        "with clean 1H/13C spectra only in exceptional cases, with purity evidence (HPLC/GC). "
        "EA mandatory for natural products. Rf if purified by chromatography. 19F/29Si/31P when "
        "relevant. Known compounds: 1H, 13C and MS (any MS) plus a reference.",
    },
    {
        "key": "wiley_chemeurj",
        "name": "Chemistry – A European Journal",
        "publisher": "Wiley-VCH / Chemistry Europe",
        "source_url": "https://chemistry-europe.onlinelibrary.wiley.com/hub/journal/15213765/notice-to-authors",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c"],
                "identity_one_of": [["ea"], ["hrms", "hplc"]],
                "solid_needs_mp": True,
                "chiral_needs_alpha": True,
                "chiral_needs_ee": True,
                "spectra_copies": ["nmr_1h", "nmr_13c"],
            },
            "known": {"required": ["nmr_1h", "nmr_13c", "hrms"], "needs_reference": True},
        },
        "notes": "Information for Authors version 09/26: as Angewandte, but no HRMS ppm limit "
        "is stated (5 ppm is used for the check). Rf if purified by chromatography.",
    },
    {
        "key": "rsc_obc",
        "name": "Organic & Biomolecular Chemistry",
        "publisher": "RSC",
        "source_url": "https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/organic-and-biomolecular-chemistry",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c"],
                "identity_one_of": [["hrms"], ["ea"]],
                "hrms_mz": 0.003,
                "chiral_needs_alpha": True,
                "chiral_needs_ee": True,
                "spectra_copies": ["nmr_1h", "nmr_13c"],
            },
            "known": {"required": [], "needs_reference": True},
        },
        "notes": "HRMS within 0.003 m/z of a parent-derived ion; EA only if HRMS is not "
        "available. 1H spectra with no more than trace unassigned peaks. IR when chemically "
        "necessary. Proof of absolute configuration. Known compounds by a new method: copies of "
        "1H NMR spectra.",
    },
    {
        "key": "rsc_chemsci",
        "name": "Chemical Science",
        "publisher": "RSC",
        "source_url": "https://www.rsc.org/publishing/publish-with-us/publish-a-journal-article/experimental-reporting",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c"],
                "identity_one_of": [["ea"], ["hrms"]],
                "solid_needs_mp": True,
                "chiral_needs_alpha": True,
                "chiral_needs_ee": True,
                "spectra_copies": ["nmr_1h", "nmr_13c"],
            },
            "known": {"required": [], "needs_reference": True},
        },
        "notes": "General RSC experimental-reporting guidance. EA recommended; otherwise at "
        "least HRMS with assigned NMR free of visible impurities (no tolerance stated: 5 ppm is "
        "used for the check). IR when it supports functional-group changes.",
    },
    {
        "key": "nature_chem",
        "name": "Nature Chemistry",
        "publisher": "Springer Nature",
        "source_url": "https://www.nature.com/nchem/submission-guidelines/aip-and-formatting",
        "rules": {
            "new": {
                "required": ["nmr_1h", "nmr_13c", "hrms"],
                "ea_percent": 0.4,
                "solid_needs_mp": True,
            },
            "known": {"required": [], "needs_reference": True},
        },
        "notes": "MS required, HRMS preferred (low-resolution MS is acceptable). Purity by "
        "high-field 1H/13C NMR; EA (±0.4%) encouraged, not required. Rotation optional. "
        "Spectra images encouraged for key compounds. Central known compounds: a statement of "
        "source, identity and purity.",
    },
]


def add(apps, schema_editor):
    JournalProfile = apps.get_model("projects", "JournalProfile")
    for p in PROFILES:
        JournalProfile.objects.update_or_create(
            key=p["key"], group=None, defaults={**p, "checked_on": CHECKED}
        )


def remove(apps, schema_editor):
    JournalProfile = apps.get_model("projects", "JournalProfile")
    JournalProfile.objects.filter(group=None, key__in=[p["key"] for p in PROFILES]).delete()


class Migration(migrations.Migration):
    dependencies = [("projects", "0005_compounds_and_si")]

    operations = [migrations.RunPython(add, remove)]
