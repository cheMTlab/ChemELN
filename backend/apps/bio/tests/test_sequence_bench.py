"""The sequence bench: translation, ORFs, restriction digests, primers, protein properties."""

import pytest

from apps.bio import protein, restriction, sequence

pytestmark = pytest.mark.django_db

# a small plasmid-like sequence: EcoRI at 11, BamHI further along
PIECE = "AAAAAAAAAA" + "GAATTC" + "TTTTTTTTTT" + "GGATCC" + "CCCCCCCCCC"


def test_translation_and_frames():
    assert sequence.translate("ATGGCTTGGTAA") == "MAW*"
    assert sequence.translate("AATGGCTTAA", frame=1) == "MA*"
    assert sequence.translate("ATGGCTTAAGGG", stop_at_first=True) == "MA"
    frames = sequence.six_frames("ATGGCTTAA")
    assert [f["frame"] for f in frames] == ["+1", "+2", "+3", "−1", "−2", "−3"]
    assert frames[0]["protein"] == "MA*"
    assert frames[3]["protein"] == sequence.translate(sequence.reverse_complement("ATGGCTTAA"))


def test_orfs_on_both_strands_and_across_the_join():
    straight = "GGG" + "ATG" + "GCT" * 60 + "TAA" + "GGG"
    orfs = sequence.find_orfs(straight, min_aa=50)
    assert orfs[0]["aa"] == 61 and orfs[0]["start"] == 4 and orfs[0]["strand"] == 1
    assert orfs[0]["protein"].startswith("MAAA") and "*" not in orfs[0]["protein"]
    assert sequence.find_orfs(straight, min_aa=200) == []

    reverse = sequence.reverse_complement(straight)
    back = sequence.find_orfs(reverse, min_aa=50)
    assert back[0]["strand"] == -1 and back[0]["aa"] == 61

    # the ATG sits near the end and the stop is past the join
    circ = "GCT" * 40 + "TAA" + "GGGG" + "ATG" + "GCT" * 10
    wrapped = sequence.find_orfs(circ, min_aa=20, circular=True)
    assert wrapped and wrapped[0]["wraps"] is True
    assert not any(o["wraps"] for o in sequence.find_orfs(circ, min_aa=20))


def test_restriction_sites_fragments_and_single_cutters():
    sites = restriction.sites(PIECE, ["EcoRI", "BamHI", "NotI"])
    assert [(s["enzyme"], s["cut"]) for s in sites] == [("EcoRI", 11), ("BamHI", 27)]
    assert sites[0]["overhang"] == "4 nt 5′ overhang"

    pieces = restriction.digest(PIECE, ["EcoRI", "BamHI"])
    assert [p["length"] for p in pieces] == [16, 15, 11]  # largest first, as on a gel
    assert sum(p["length"] for p in pieces) == len(PIECE)

    table = restriction.summary(PIECE, ["EcoRI", "BamHI", "NotI"])
    assert [t["enzyme"] for t in table] == ["BamHI", "EcoRI", "NotI"]  # cutters first
    assert table[2]["cuts"] == 0
    assert restriction.overhang("SmaI") == "blunt" and "3′" in restriction.overhang("PstI")


def test_type_iis_enzymes_cut_outside_their_site():
    forward = "AAAA" + "GGTCTC" + "ACGTACGT" + "AAAA"
    hit = restriction.sites(forward, ["BsaI"])[0]
    assert hit["strand"] == 1 and hit["start"] == 5 and hit["cut"] == 11

    back = "A" * 12 + sequence.reverse_complement("GGTCTC") + "A" * 8
    hit = restriction.sites(back, ["BsaI"])[0]
    assert hit["strand"] == -1 and hit["cut"] == 7  # upstream of the site
    assert restriction.summary(forward, ["BsaI"])[0]["type_iis"] is True


def test_a_circular_sequence_is_cut_across_the_join():
    circ = "ATTC" + "A" * 30 + "GA"  # GA | ATTC spans the join
    assert restriction.sites(circ, ["EcoRI"]) == []
    assert [s["cut"] for s in restriction.sites(circ, ["EcoRI"], circular=True)] == [35]
    whole = restriction.digest(circ, ["EcoRI"], circular=True)
    assert [p["length"] for p in whole] == [len(circ)]  # one cut opens the circle

    twice = "GAATTC" + "A" * 20 + "GAATTC" + "T" * 10
    assert [p["length"] for p in restriction.digest(twice, ["EcoRI"], circular=True)] == [26, 16]


def test_primer_sites_and_amplicon():
    template = (
        "ATGCGTACGTTAGCAAGGCTTACGATCGATCGGCTAGCTAGCTTAGCATCGACTGACTAGCATCG"
        "AATTCGGCATCGATCGTACGTAGCTAGCATCGATCAGCATCGACTAGCATCG"
    )
    fwd, rev = template[5:28], sequence.reverse_complement(template[80:103])
    hit = sequence.primer_sites(template, fwd)[0]
    assert hit["strand"] == 1 and hit["matched"] == 23 and hit["tail"] == 0
    amp = sequence.amplicon(template, fwd, rev)
    assert amp["length"] == 98 and amp["start"] == 6

    # a 5' tail (here an EcoRI site) does not stop the primer from being found
    tailed = sequence.amplicon(template, "GGGGAATTC" + fwd, rev)
    assert tailed["length"] == 98
    assert sequence.primer_sites(template, "GGGGAATTC" + fwd)[0]["tail"] == 9
    assert sequence.amplicon(template, "ACGTACGTACGTACGTACGTACG", rev) is None


def test_fasta_and_genbank_are_both_read():
    records = sequence.parse_fasta(">p1 my plasmid\nATGC\nGGTT\n>p2\nAAAA\n")
    assert records == [
        {"name": "p1 my plasmid", "sequence": "ATGCGGTT"},
        {"name": "p2", "sequence": "AAAA"},
    ]
    with pytest.raises(ValueError):
        sequence.parse_fasta("ATGC")


def test_protein_properties():
    # bovine serum albumin fragment
    p = protein.properties(
        "MKWVTFISLLFLFSSAYSRGVFRRDTHKSEIAHRFKDLGEEHFKGLVLIAFSQYLQQCPFDEHVKLVNELTEFAK"
    )
    assert p["length"] == 75
    assert p["mass_da"] == pytest.approx(8882, abs=2)
    assert p["extinction_reduced"] == 5500 + 2 * 1490  # 1 Trp, 2 Tyr
    assert p["extinction_cystine"] == p["extinction_reduced"]  # a single Cys makes no cystine
    assert 8 < p["pi"] < 9 and p["charge_ph7"] > 0
    assert p["composition"][0]["aa"] == "A" and p["gravy"] < 0

    assert protein.properties("GGGG")["no_aromatics"] is True
    assert protein.isoelectric_point("DDDDEEEE") < 4 < protein.isoelectric_point("KKKKRRRR")
    assert protein.looks_like_protein("MKWVTFISLLFLFSSAYSR") is True
    assert protein.looks_like_protein("ATGCGTACGTTAGCAAGG") is False
    with pytest.raises(ValueError):
        protein.clean_protein("MKWJJJ")


def test_sequence_tools_endpoint(api, make_user, member_of):
    u = make_user()
    member_of(u)
    api.force_authenticate(u)
    r = api.post(
        "/api/bio/sequence-tools/",
        {"sequence": PIECE, "forward_primer": PIECE[:20], "min_orf_aa": 10},
        format="json",
    )
    assert r.status_code == 200, r.json()
    d = r.json()
    assert d["kind"] == "dna" and d["dna"]["length"] == len(PIECE)
    assert d["single_cutters"] == ["BamHI", "EcoRI"] and "NotI" in d["non_cutters"]
    assert [p["length"] for p in d["digest"]] == [16, 15, 11]
    assert d["primers"]["forward"]["sites"][0]["strand"] == 1
    assert len(d["frames"]) == 6

    prot = api.post(
        "/api/bio/sequence-tools/", {"sequence": ">p\nMKWVTFISLLFLFSSAYSR"}, format="json"
    ).json()
    assert prot["kind"] == "protein" and prot["format"] == "FASTA" and prot["name"] == "p"
    assert prot["protein"]["length"] == 19

    gb = api.post(
        "/api/bio/sequence-tools/",
        {
            "sequence": "LOCUS       pTest      36 bp    DNA     circular\nORIGIN\n        1 "
            + PIECE[:36].lower()
            + "\n//\n"
        },
        format="json",
    ).json()
    assert gb["format"] == "GenBank" and gb["circular"] is True and gb["name"] == "pTest"

    # Z is an amino-acid letter, so this is read as a (very short) protein
    assert (
        api.post("/api/bio/sequence-tools/", {"sequence": "ATGZZZ"}, format="json").json()["kind"]
        == "protein"
    )
    for body in ({"sequence": "ATGZZZ", "kind": "dna"}, {"sequence": "ATGJJJ"}):
        assert api.post("/api/bio/sequence-tools/", body, format="json").status_code == 400

    enzymes = api.get("/api/bio/enzymes/").json()
    assert "EcoRI" in enzymes["common"]
    assert any(e["name"] == "BsaI" and e["type_iis"] for e in enzymes["enzymes"])
