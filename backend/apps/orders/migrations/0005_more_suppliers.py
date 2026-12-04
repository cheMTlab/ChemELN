"""About 50 well-known chemical suppliers to start with; everyone who can edit the inventory
can rename, remove or add suppliers afterwards."""

from django.db import migrations

SUPPLIERS = [
    ("Fisher Scientific", "https://www.fishersci.com"),
    ("Alfa Aesar (Thermo Scientific)", "https://www.alfa.com"),
    ("Acros Organics (Thermo Scientific)", "https://www.acros.com"),
    ("Oakwood Chemical", "https://oakwoodchemical.com"),
    ("Enamine", "https://enamine.net"),
    ("Strem Chemicals (Ascensus)", "https://www.strem.com"),
    ("Santa Cruz Biotechnology", "https://www.scbt.com"),
    ("VWR (Avantor)", "https://www.vwr.com"),
    ("Chem-Impex", "https://www.chemimpex.com"),
    ("AK Scientific", "https://aksci.com"),
    ("Matrix Scientific", "https://www.matrixscientific.com"),
    ("Frontier Specialty Chemicals", "https://www.frontierspecialtychemicals.com"),
    ("Manchester Organics", "https://www.manchesterorganics.com"),
    ("Key Organics", "https://www.keyorganics.net"),
    ("ChemScene", "https://www.chemscene.com"),
    ("MedChemExpress", "https://www.medchemexpress.com"),
    ("Cayman Chemical", "https://www.caymanchem.com"),
    ("Selleck Chemicals", "https://www.selleckchem.com"),
    ("Toronto Research Chemicals", "https://www.trc-canada.com"),
    ("Cambridge Isotope Laboratories", "https://www.isotope.com"),
    ("Eurisotop", "https://www.eurisotop.com"),
    ("Biosynth", "https://www.biosynth.com"),
    ("Spectrum Chemical", "https://www.spectrumchemical.com"),
    ("Honeywell Research Chemicals (Fluka, Riedel-de Haën)", "https://lab.honeywell.com"),
    ("Glentham Life Sciences", "https://www.glentham.com"),
    ("Gelest", "https://www.gelest.com"),
    ("Rieke Metals", "https://www.riekemetals.com"),
    ("Johnson Matthey", "https://matthey.com"),
    ("Umicore Precious Metals Chemistry", "https://pmc.umicore.com"),
    ("Molport", "https://www.molport.com"),
    ("eMolecules", "https://www.emolecules.com"),
    ("Activate Scientific", "https://www.activate-scientific.com"),
    ("AstaTech", "https://www.astatechinc.com"),
    ("Synthonix", "https://www.synthonix.com"),
    ("PharmaBlock", "https://www.pharmablock.com"),
    ("WuXi LabNetwork", "https://www.labnetwork.com"),
    ("Leyan", "https://www.leyan.com"),
    ("Macklin", "https://www.macklin.cn"),
    ("Aladdin", "https://www.aladdin-e.com"),
    ("J&K Scientific", "https://www.jk-sci.com"),
    ("Energy Chemical", "https://www.energy-chemical.com"),
    ("FUJIFILM Wako", "https://labchem-wako.fujifilm.com"),
    ("Kanto Chemical", "https://www.kanto.co.jp"),
    ("Nacalai Tesque", "https://www.nacalai.com"),
    ("Iris Biotech", "https://www.iris-biotech.de"),
    ("Bachem", "https://www.bachem.com"),
    ("Biosolve", "https://shop.biosolve-chemicals.eu"),
]


def forward(apps, schema_editor):
    Supplier = apps.get_model("orders", "Supplier")
    for name, website in SUPPLIERS:
        if not Supplier.objects.filter(name__iexact=name).exists():
            Supplier.objects.create(name=name, website=website)


class Migration(migrations.Migration):
    dependencies = [("orders", "0004_seed_catalogue_suppliers")]
    operations = [migrations.RunPython(forward, migrations.RunPython.noop)]
