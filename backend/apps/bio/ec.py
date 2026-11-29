"""Enzyme Commission (EC) classification: classes and the main subclasses (IUBMB)."""

import re

EC_RE = re.compile(r"^(\d{1,2})\.(\d{1,2}|-)\.(\d{1,3}|-)\.(n?\d{1,4}|-)$")

CLASSES = {
    "1": "Oxidoreductases",
    "2": "Transferases",
    "3": "Hydrolases",
    "4": "Lyases",
    "5": "Isomerases",
    "6": "Ligases",
    "7": "Translocases",
}

SUBCLASSES = {
    "1.1": "Acting on the CH-OH group of donors",
    "1.2": "Acting on the aldehyde or oxo group of donors",
    "1.3": "Acting on the CH-CH group of donors",
    "1.4": "Acting on the CH-NH2 group of donors",
    "1.5": "Acting on the CH-NH group of donors",
    "1.6": "Acting on NADH or NADPH",
    "1.7": "Acting on other nitrogenous compounds as donors",
    "1.8": "Acting on a sulfur group of donors",
    "1.9": "Acting on a heme group of donors",
    "1.10": "Acting on diphenols and related substances as donors",
    "1.11": "Acting on a peroxide as acceptor (peroxidases)",
    "1.13": "Acting on single donors with incorporation of O2 (oxygenases)",
    "1.14": "Acting on paired donors with incorporation of O2 (monooxygenases)",
    "1.15": "Acting on superoxide as acceptor",
    "1.17": "Acting on CH or CH2 groups",
    "1.97": "Other oxidoreductases",
    "2.1": "Transferring one-carbon groups",
    "2.2": "Transferring aldehyde or ketonic groups",
    "2.3": "Acyltransferases",
    "2.4": "Glycosyltransferases",
    "2.5": "Transferring alkyl or aryl groups other than methyl",
    "2.6": "Transferring nitrogenous groups (transaminases)",
    "2.7": "Transferring phosphorus-containing groups (kinases, polymerases)",
    "2.8": "Transferring sulfur-containing groups",
    "3.1": "Acting on ester bonds (esterases, lipases, nucleases)",
    "3.2": "Glycosylases",
    "3.3": "Acting on ether bonds",
    "3.4": "Acting on peptide bonds (peptidases, proteases)",
    "3.5": "Acting on carbon-nitrogen bonds other than peptide bonds (amidases)",
    "3.6": "Acting on acid anhydrides (ATPases, GTPases)",
    "3.7": "Acting on carbon-carbon bonds",
    "3.8": "Acting on halide bonds (dehalogenases)",
    "4.1": "Carbon-carbon lyases (aldolases, decarboxylases)",
    "4.2": "Carbon-oxygen lyases (dehydratases)",
    "4.3": "Carbon-nitrogen lyases (ammonia lyases)",
    "4.4": "Carbon-sulfur lyases",
    "4.6": "Phosphorus-oxygen lyases (cyclases)",
    "5.1": "Racemases and epimerases",
    "5.2": "cis-trans Isomerases",
    "5.3": "Intramolecular oxidoreductases",
    "5.4": "Intramolecular transferases (mutases)",
    "5.5": "Intramolecular lyases",
    "5.6": "Isomerases altering macromolecular conformation",
    "6.1": "Forming carbon-oxygen bonds (aminoacyl-tRNA ligases)",
    "6.2": "Forming carbon-sulfur bonds",
    "6.3": "Forming carbon-nitrogen bonds",
    "6.4": "Forming carbon-carbon bonds (carboxylases)",
    "6.5": "Forming phosphoric ester bonds (DNA/RNA ligases)",
    "7.1": "Catalysing the translocation of hydrons",
    "7.2": "Catalysing the translocation of inorganic cations",
    "7.4": "Catalysing the translocation of amino acids and peptides",
    "7.5": "Catalysing the translocation of carbohydrates",
    "7.6": "Catalysing the translocation of other compounds",
}

# Common lab enzymes for quick entry (name → EC)
COMMON = {
    "Lysozyme": "3.2.1.17",
    "Trypsin": "3.4.21.4",
    "Proteinase K": "3.4.21.64",
    "DNase I": "3.1.21.1",
    "RNase A": "4.6.1.18",
    "Taq DNA polymerase": "2.7.7.7",
    "T4 DNA ligase": "6.5.1.1",
    "EcoRI": "3.1.21.4",
    "BamHI": "3.1.21.4",
    "Alkaline phosphatase": "3.1.3.1",
    "Horseradish peroxidase": "1.11.1.7",
    "Glucose oxidase": "1.1.3.4",
    "Catalase": "1.11.1.6",
    "Lipase B (Candida antarctica, CALB)": "3.1.1.3",
    "Alcohol dehydrogenase": "1.1.1.1",
    "Ketoreductase": "1.1.1.184",
    "Transaminase (ω-TA)": "2.6.1.18",
    "Glucose dehydrogenase": "1.1.1.47",
    "Carbonic anhydrase": "4.2.1.1",
    "β-Galactosidase": "3.2.1.23",
    "Penicillin acylase": "3.5.1.11",
    "Laccase": "1.10.3.2",
    "Cytochrome P450 BM3": "1.14.14.1",
    "Ene-reductase (OYE)": "1.6.99.1",
    "Imine reductase": "1.5.1.48",
}


def classify(ec: str) -> dict:
    ec = (ec or "").strip()
    m = EC_RE.match(ec)
    if not m:
        return {"valid": False}
    c, sub = m.group(1), m.group(2)
    return {
        "valid": True,
        "class": c,
        "class_name": CLASSES.get(c, "Unknown class"),
        "subclass": f"{c}.{sub}" if sub != "-" else "",
        "subclass_name": SUBCLASSES.get(f"{c}.{sub}", ""),
    }
