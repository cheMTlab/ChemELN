"""Common chemical suppliers with a catalogue search link (editable by purchasing staff).

Links were checked to open the supplier's own search for a CAS number. A supplier already in
the list under the same name or a common alias (Merck, Alfa Aesar, ...) only gets the link
filled in when it has none, so nothing is duplicated.
"""

from django.db import migrations

SUPPLIERS = [
    ("Sigma-Aldrich", ["Sigma-Aldrich (Merck)", "Sigma Aldrich", "Merck", "Sigma", "MilliporeSigma"],
     "https://www.sigmaaldrich.com",
     "https://www.sigmaaldrich.com/search/{cas}?focus=products&page=1&perpage=30"
     "&sort=relevance&term={cas}&type=product"),
    ("BLD Pharm", ["BLDpharm", "BLD Pharmatech"], "https://www.bldpharm.com",
     "https://www.bldpharm.com/products/{cas}.html"),
    ("Fluorochem", [], "https://fluorochem.co.uk", "https://fluorochem.co.uk/?s={q}"),
    ("TCI", ["TCI Chemicals", "Tokyo Chemical Industry", "TCI Europe"],
     "https://www.tcichemicals.com", "https://www.tcichemicals.com/search?text={q}"),
    ("Thermo Fisher", ["Thermo Fisher (Alfa Aesar, Acros)", "Thermo Fisher Scientific",
                       "Alfa Aesar", "Acros", "Acros Organics", "Fisher Scientific"],
     "https://www.thermofisher.com", "https://www.thermofisher.com/search/results?query={q}"),
    ("Ambeed", [], "https://www.ambeed.com", "https://www.ambeed.com/products/{cas}.html"),
    ("abcr", ["ABCR", "abcr GmbH"], "https://www.abcr.com",
     "https://www.abcr.com/de_en/catalogsearch/result/?q={q}"),
    ("Apollo Scientific", ["Apollo"], "https://store.apolloscientific.co.uk",
     "https://store.apolloscientific.co.uk/search?search={q}"),
    ("Carl Roth", ["Roth"], "https://www.carlroth.com",
     "https://www.carlroth.com/com/en/search?q={q}"),
    ("Combi-Blocks", ["Combi Blocks"], "https://www.combi-blocks.com",
     "https://www.combi-blocks.com/cgi-bin/find.cgi?search={q}"),
]


def seed(apps, schema_editor):
    Supplier = apps.get_model("orders", "Supplier")
    for name, aliases, website, url in SUPPLIERS:
        existing = None
        for n in [name, *aliases]:
            existing = Supplier.objects.filter(name__iexact=n).first()
            if existing:
                break
        if existing is None:
            Supplier.objects.create(name=name, website=website, search_url=url)
        elif not existing.search_url:
            existing.search_url = url
            existing.website = existing.website or website
            existing.save(update_fields=["search_url", "website"])


class Migration(migrations.Migration):
    dependencies = [("orders", "0003_supplier_offers")]
    operations = [migrations.RunPython(seed, migrations.RunPython.noop)]
