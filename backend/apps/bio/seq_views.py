"""The sequence bench: one call that reads a sequence and says everything about it."""

from __future__ import annotations

from drf_spectacular.utils import extend_schema
from rest_framework import serializers
from rest_framework.decorators import api_view
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response

from . import protein, restriction, sequence

MAX_LENGTH = 300_000  # a bacterial genome is too much for a browser page


class SequenceToolsSerializer(serializers.Serializer):
    sequence = serializers.CharField(trim_whitespace=False)
    kind = serializers.ChoiceField(choices=["auto", "dna", "protein"], default="auto")
    circular = serializers.BooleanField(default=False)
    enzymes = serializers.ListField(child=serializers.CharField(), required=False, allow_empty=True)
    min_orf_aa = serializers.IntegerField(default=60, min_value=10, max_value=2000)
    forward_primer = serializers.CharField(required=False, allow_blank=True)
    reverse_primer = serializers.CharField(required=False, allow_blank=True)


def _read(text: str) -> dict:
    """A pasted sequence, FASTA record or GenBank file."""
    text = (text or "").strip()
    if text.startswith("LOCUS"):
        gb = sequence.parse_genbank(text)
        return {
            "name": gb["name"],
            "sequence": gb["sequence"],
            "circular": gb["circular"],
            "features": gb["features"],
            "format": "GenBank",
            "definition": gb["definition"],
        }
    if text.startswith(">"):
        records = sequence.parse_fasta(text)
        return {
            "name": records[0]["name"],
            "sequence": records[0]["sequence"],
            "format": "FASTA",
            "records": len(records),
        }
    return {"name": "", "sequence": text, "format": "plain"}


@extend_schema(request=SequenceToolsSerializer, responses=serializers.Serializer)
@api_view(["POST"])
def sequence_tools(request):
    """Read a DNA or protein sequence and return everything the bench page shows.

    DNA: length, GC, Tm, reverse complement, the six reading frames, open reading frames,
    restriction sites and the fragments a digest would give, and where a primer pair binds.
    Protein: mass, ε280, pI, charge and composition. Nothing is saved.
    """
    s = SequenceToolsSerializer(data=request.data)
    s.is_valid(raise_exception=True)
    d = s.validated_data
    try:
        read = _read(d["sequence"])
    except ValueError as e:
        raise ValidationError({"sequence": str(e)}) from e
    raw = read["sequence"]
    if len(raw) > MAX_LENGTH:
        raise ValidationError(
            {"sequence": f"Too long ({len(raw):,} letters). The limit is {MAX_LENGTH:,}."}
        )
    kind = d["kind"]
    if kind == "auto":
        kind = "protein" if protein.looks_like_protein(raw) else "dna"
    out: dict = {
        "kind": kind,
        "name": read["name"],
        "format": read["format"],
        "circular": bool(read.get("circular") or d["circular"]),
        "features": read.get("features", []),
        "definition": read.get("definition", ""),
        "records": read.get("records", 1),
    }

    if kind == "protein":
        try:
            seq = protein.clean_protein(raw)
        except ValueError as e:
            raise ValidationError({"sequence": str(e)}) from e
        out["sequence"] = seq
        out["protein"] = protein.properties(seq)
        return Response(out)

    try:
        seq = sequence.clean(raw)
    except ValueError as e:
        raise ValidationError({"sequence": str(e)}) from e
    circular = out["circular"]
    out["sequence"] = seq
    out["dna"] = {
        "length": len(seq),
        "gc_content": sequence.gc_content(seq),
        "tm": sequence.melting_temperature(seq) if len(seq) <= 60 else None,
        "reverse_complement": sequence.reverse_complement(seq),
        "counts": {b: seq.count(b) for b in "ACGT"},
        "ambiguous": sum(1 for c in seq if c not in "ACGT"),
        "mass_kda_ds": round((len(seq) * 617.96 + 36.04) / 1000, 1) if seq else None,
    }
    out["frames"] = sequence.six_frames(seq)
    out["orfs"] = sequence.find_orfs(seq, d["min_orf_aa"], circular)
    for orf in out["orfs"][:5]:  # what the longest ORFs would make, ready to copy
        orf["properties"] = protein.properties(orf["protein"])
    names = [e for e in (d.get("enzymes") or restriction.COMMON) if e in restriction.ENZYMES]
    out["enzymes"] = restriction.summary(seq, names, circular)
    out["sites"] = restriction.sites(seq, names, circular)
    cutters = [e["enzyme"] for e in out["enzymes"] if e["cuts"]]
    out["digest"] = restriction.digest(seq, cutters, circular) if cutters else []
    out["single_cutters"] = [e["enzyme"] for e in out["enzymes"] if e["cuts"] == 1]
    out["non_cutters"] = [e["enzyme"] for e in out["enzymes"] if e["cuts"] == 0]

    fwd, rev = (d.get("forward_primer") or "").strip(), (d.get("reverse_primer") or "").strip()
    if fwd or rev:
        primers = {}
        for label, p in (("forward", fwd), ("reverse", rev)):
            if not p:
                continue
            try:
                clean_p = sequence.clean(p)
            except ValueError as e:
                raise ValidationError({f"{label}_primer": str(e)}) from e
            primers[label] = {
                "length": len(clean_p),
                "gc_content": sequence.gc_content(clean_p),
                "tm": sequence.melting_temperature(clean_p),
                "sites": sequence.primer_sites(seq, clean_p, circular),
            }
        if fwd and rev:
            primers["amplicon"] = sequence.amplicon(seq, fwd, rev, circular)
            tms = [primers[k]["tm"] for k in ("forward", "reverse") if primers[k]["tm"]]
            if len(tms) == 2:
                primers["tm_difference"] = round(abs(tms[0] - tms[1]), 1)
        out["primers"] = primers
    return Response(out)


@api_view(["GET"])
def enzyme_list(request):
    """Every restriction enzyme CheMTlab knows, and the default selection."""
    return Response(
        {
            "common": restriction.COMMON,
            "enzymes": [
                {
                    "name": name,
                    "site": site,
                    "overhang": restriction.overhang(name),
                    "type_iis": top > len(site),
                }
                for name, (site, top, _b) in sorted(restriction.ENZYMES.items())
            ],
        }
    )
