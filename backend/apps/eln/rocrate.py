"""FAIR export: an experiment as an RO-Crate 1.1 zip (ro-crate-metadata.json + files).

The crate is self-describing (JSON-LD, schema.org) and can be deposited in Zenodo,
Chemotion Repository or any RO-Crate-aware repository.
"""

import io
import json
import os
import zipfile

from django.conf import settings
from django.utils import timezone

from . import services
from .models import Experiment

CONTEXT = "https://w3id.org/ro/crate/1.1/context"


def _person(user) -> dict:
    pid = f"https://orcid.org/{user.orcid}" if user.orcid else f"#person-{user.id}"
    return {"@id": pid, "@type": "Person", "name": user.display_name}


def build(experiment: Experiment) -> bytes:
    owner = experiment.owner
    author = _person(owner)
    files, graph_files, chem = [], [], []

    for a in experiment.attachments.all():
        path = f"data/{a.name}"
        files.append((path, a.file))
        graph_files.append(
            {
                "@id": path,
                "@type": "File",
                "name": a.name,
                "description": a.description or a.kind,
                "contentSize": str(a.size),
                "sha256": a.sha256,
                "encodingFormat": os.path.splitext(a.name)[1].lstrip(".")
                or "application/octet-stream",
            }
        )

    for c in experiment.components.all():
        entity = {
            "@id": f"#component-{c.id}",
            "@type": "ChemicalSubstance",
            "name": c.name,
            "roleName": c.role,
        }
        if c.smiles:
            entity["smiles"] = c.smiles
        if c.compound_id and c.compound.inchikey:
            entity["inChIKey"] = c.compound.inchikey
        if c.compound_id and c.compound.cas:
            entity["identifier"] = f"CAS:{c.compound.cas}"
        if c.mw:
            entity["molecularWeight"] = {
                "@type": "QuantitativeValue",
                "value": c.mw,
                "unitText": "g/mol",
            }
        amounts = {
            k: getattr(c, k)
            for k in (
                "equivalents",
                "mmol",
                "mass_mg",
                "volume_ml",
                "actual_mass_mg",
                "yield_percent",
            )
            if getattr(c, k) is not None
        }
        if amounts:
            entity["additionalProperty"] = [
                {"@type": "PropertyValue", "name": k, "value": v} for k, v in amounts.items()
            ]
        if c.characterization:
            entity["additionalProperty"] = entity.get("additionalProperty", []) + [
                {"@type": "PropertyValue", "name": k, "value": v}
                for k, v in c.characterization.items()
                if v
            ]
        chem.append(entity)

    record = {
        "experiment": {
            "code": experiment.code,
            "title": experiment.title,
            "kind": experiment.kind,
            "status": experiment.status,
            "group": experiment.group.name,
            "project": experiment.project.name if experiment.project else None,
            "conditions": {
                k: getattr(experiment, k)
                for k in ("temperature", "duration", "atmosphere", "solvent")
            },
            "aim": experiment.aim,
            "procedure": experiment.procedure,
            "observations": experiment.observations,
            "workup": experiment.workup,
            "conclusion": experiment.conclusion,
            "reaction_smiles": experiment.reaction_smiles,
            "analyses": [
                {
                    "name": an.name,
                    "technique": an.document_type,
                    "parameters": an.parameters,
                    "result_type": an.result_type,
                    "result": an.result_value,
                    "product": an.component.name if an.component_id else None,
                }
                for an in experiment.analyses.select_related("component")
            ],
        },
        "signatures": [
            {
                "kind": s.kind,
                "user": s.user.display_name,
                "at": s.created_at.isoformat(),
                "content_hash": s.content_hash,
                "ledger_hash": s.hash,
            }
            for s in experiment.signatures.select_related("user")
        ],
        "content_hash": services.content_hash(experiment),
    }

    extra = [
        {
            "@id": "experiment.json",
            "@type": "File",
            "name": "Full notebook record",
            "encodingFormat": "application/json",
        },
    ]
    if experiment.reaction_rxn:
        extra.append(
            {
                "@id": "reaction.rxn",
                "@type": "File",
                "name": "Reaction (MDL RXN)",
                "encodingFormat": "chemical/x-mdl-rxnfile",
            }
        )

    root = {
        "@id": "./",
        "@type": "Dataset",
        "name": f"{experiment.code}: {experiment.title}",
        "description": experiment.aim or experiment.title,
        "identifier": experiment.code,
        "datePublished": timezone.now().date().isoformat(),
        "dateCreated": experiment.created_at.isoformat(),
        "author": {"@id": author["@id"]},
        "publisher": {"@id": "#instance"},
        "license": {"@id": "https://creativecommons.org/licenses/by/4.0/"},
        "keywords": experiment.tags,
        "hasPart": [{"@id": f["@id"]} for f in graph_files + extra],
        "about": [{"@id": c["@id"]} for c in chem],
        "variableMeasured": [
            {"@type": "PropertyValue", "name": "yield", "value": c.yield_percent, "unitText": "%"}
            for c in experiment.components.all()
            if c.yield_percent is not None
        ],
    }
    metadata = {
        "@context": CONTEXT,
        "@graph": [
            {
                "@id": "ro-crate-metadata.json",
                "@type": "CreativeWork",
                "conformsTo": {"@id": "https://w3id.org/ro/crate/1.1"},
                "about": {"@id": "./"},
            },
            root,
            author,
            {
                "@id": "#instance",
                "@type": "Organization",
                "name": settings.CHEMTLAB["INSTANCE_NAME"],
            },
            {
                "@id": "https://creativecommons.org/licenses/by/4.0/",
                "@type": "CreativeWork",
                "name": "CC BY 4.0",
            },
            *graph_files,
            *extra,
            *chem,
        ],
    }

    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("ro-crate-metadata.json", json.dumps(metadata, indent=2, ensure_ascii=False))
        z.writestr("experiment.json", json.dumps(record, indent=2, ensure_ascii=False, default=str))
        if experiment.reaction_rxn:
            z.writestr("reaction.rxn", experiment.reaction_rxn)
        for path, f in files:
            f.open("rb")
            try:
                z.writestr(path, f.read())
            finally:
                f.close()
    return buf.getvalue()
