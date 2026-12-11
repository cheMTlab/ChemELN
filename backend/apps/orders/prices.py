"""Price comparison for a compound.

Gathers every price the institution knows: catalogue offers people entered, what was paid in
past orders, and the purchase price of bottles bought outside the order system. Each is turned
into a price per gram (volumes through the density, moles through the molar mass) and per mole,
so a 25 g bottle and a 1 L bottle compare directly.
"""

import re
from datetime import date, timedelta
from decimal import Decimal

from django.conf import settings

from apps.inventory.models import USABLE_STATUSES, Container
from apps.inventory.units import IncompatibleUnits, convert, dimension
from apps.orgs.permissions import inventory_group_ids

from .models import Order, OrderStatus, Supplier, SupplierOffer

STALE_AFTER = timedelta(days=365)


def grams(amount: Decimal, unit: str, compound) -> Decimal | None:
    """Package size in grams, or None when it cannot be known (no density, pieces, ...)."""
    try:
        dim = dimension(unit)
    except KeyError:
        return None
    try:
        if dim == "mass":
            return convert(amount, unit, "g")
        if dim == "volume" and compound.density:
            return convert(amount, unit, "mL") * Decimal(compound.density)
        if dim == "moles" and compound.mw:
            return convert(amount, unit, "mol") * Decimal(compound.mw)
    except IncompatibleUnits:
        return None
    return None


_SYMBOLS = {"€": "EUR", "$": "USD", "£": "GBP", "¥": "CNY", "CHF": "CHF"}
_PACK = re.compile(r"(\d+(?:[.,]\d+)?)\s*(mg|g|kg|µl|ul|ml|l|mmol|mol)\b", re.I)
_PRICE = re.compile(
    r"(?:(€|\$|£|¥|CHF|EUR|USD|GBP|CNY)\s*(\d[\d,.]*\d|\d))"
    r"|(?:(\d[\d,.]*\d|\d)\s*(€|\$|£|¥|CHF|EUR|USD|GBP|CNY))"
)
_UNIT_CASE = {
    "mg": "mg",
    "g": "g",
    "kg": "kg",
    "µl": "uL",
    "ul": "uL",
    "ml": "mL",
    "l": "L",
    "mmol": "mmol",
    "mol": "mol",
}


def _amount(s: str) -> Decimal | None:
    """A pack size: "2,5 L" is 2.5 L (decimal comma); only "1,000 mL" groups thousands."""
    s = s.strip()
    if "," in s and "." not in s:
        head, _, tail = s.rpartition(",")
        s = s.replace(",", "") if len(tail) == 3 else f"{head.replace(',', '')}.{tail}"
    return _money(s)


def _money(s: str) -> Decimal | None:
    s = s.strip()
    if "," in s and "." in s:  # 1,234.50 or 1.234,50
        s = (
            s.replace(",", "")
            if s.rfind(".") > s.rfind(",")
            else s.replace(".", "").replace(",", ".")
        )
    elif "," in s:
        head, _, tail = s.rpartition(",")
        s = f"{head}.{tail}" if len(tail) == 2 else s.replace(",", "")
    try:
        return Decimal(s)
    except Exception:  # noqa: BLE001
        return None


def parse_price_text(text: str) -> list[dict]:
    """Rows of a supplier price table copied as text: "25 g  € 45.00", "100G $120", ...

    The package size and the first price on the same line make one row; struck-through
    list prices next to discounted ones are rare in copied text, so the first price wins.
    """
    rows, seen = [], set()
    for line in text.replace("\t", " ").splitlines():
        pack = _PACK.search(line)
        if not pack:
            continue
        rest = line[pack.end() :]
        price = _PRICE.search(rest) or _PRICE.search(line[: pack.start()])
        if not price:
            continue
        sym = price.group(1) or price.group(4)
        value = _money(price.group(2) or price.group(3))
        if value is None or value <= 0:
            continue
        amount = _amount(pack.group(1))
        if amount is None or amount <= 0:
            continue
        unit = _UNIT_CASE[pack.group(2).lower()]
        key = (amount, unit)
        if key in seen:
            continue
        seen.add(key)
        rows.append(
            {
                "package_amount": float(amount),
                "package_unit": unit,
                "price": float(value),
                "currency": _SYMBOLS.get(sym, sym.upper()),
            }
        )
    return rows


def _entry(
    compound,
    *,
    source,
    ref,
    supplier,
    catalog,
    amount,
    unit,
    price,
    currency,
    when,
    purity=None,
    url="",
    lead_time=None,
    note="",
):
    g = grams(Decimal(amount), unit, compound) if amount else None
    per_g = (Decimal(price) / g) if price is not None and g else None
    per_mol = per_g * Decimal(compound.mw) if per_g is not None and compound.mw else None
    return {
        "source": source,
        "id": str(ref),
        "supplier": supplier or "",
        "catalog_number": catalog or "",
        "package_amount": float(amount) if amount is not None else None,
        "package_unit": unit,
        "grams": round(float(g), 4) if g else None,
        "price": float(price),
        "currency": currency,
        "per_g": round(float(per_g), 4) if per_g is not None else None,
        "per_mol": round(float(per_mol), 2) if per_mol is not None else None,
        # price per gram of the pure compound (a 95% grade costs more per useful gram)
        "per_g_pure": (
            round(float(per_g) * 100 / float(purity), 4) if per_g is not None and purity else None
        ),
        "date": when.isoformat() if when else None,
        "stale": bool(when and date.today() - when > STALE_AFTER),
        "purity": float(purity) if purity is not None else None,
        "url": url,
        "lead_time_days": lead_time,
        "note": note,
    }


def stock(compound, groups) -> dict:
    """What the user's groups already have, so nobody orders what is on the shelf."""
    bottles = Container.objects.filter(
        compound=compound, group__in=groups, status__in=USABLE_STATUSES, trashed_at__isnull=True
    ).select_related("location")
    total, unknown = Decimal(0), 0
    places = []
    for c in bottles:
        g = grams(c.amount, c.unit, compound)
        if g is None:
            unknown += 1
        else:
            total += g
        if c.location and c.location.name not in places:
            places.append(c.location.name)
    return {
        "bottles": len(bottles),
        "grams": round(float(total), 3) if bottles and len(bottles) > unknown else None,
        "places": places[:4],
    }


def compare(compound, user) -> dict:
    entries = []
    for o in SupplierOffer.objects.filter(compound=compound).select_related("supplier"):
        entries.append(
            _entry(
                compound,
                source="offer",
                ref=o.id,
                supplier=o.supplier_display,
                catalog=o.catalog_number,
                amount=o.package_amount,
                unit=o.package_unit,
                price=o.price,
                currency=o.currency,
                when=o.quoted_on,
                purity=o.purity,
                url=o.url,
                lead_time=o.lead_time_days,
                note=o.notes,
            )
        )
    # What was actually paid (only groups the user can see; central purchasing sees all).
    groups = inventory_group_ids(user)
    orders = Order.objects.filter(
        compound=compound, status__in=OrderStatus.COMMITTED, unit_price__isnull=False
    ).select_related("supplier")
    from .views import sees_all_orders

    if not sees_all_orders(user):
        orders = orders.filter(group__in=groups)
    for o in orders:
        when = (o.ordered_at or o.decided_at or o.created_at).date()
        entries.append(
            _entry(
                compound,
                source="order",
                ref=o.id,
                supplier=o.supplier.name if o.supplier else o.supplier_name,
                catalog=o.catalog_number,
                amount=o.package_amount,
                unit=o.package_unit,
                price=o.unit_price,
                currency=o.currency,
                when=when,
                purity=o.purity,
                note=o.number,
            )
        )
    # Bottles with a purchase price that did not come through an order.
    bottles = Container.objects.filter(
        compound=compound, price__isnull=False, orders__isnull=True, group__in=groups
    )
    for c in bottles:
        entries.append(
            _entry(
                compound,
                source="bottle",
                ref=c.id,
                supplier=c.supplier,
                catalog=c.catalog_number,
                amount=c.initial_amount,
                unit=c.unit,
                price=c.price,
                currency=c.currency,
                when=c.received_date,
                purity=c.purity,
                note=c.barcode,
            )
        )

    home = settings.CHEMTLAB["CURRENCY"]
    entries.sort(key=lambda e: (e["currency"] != home, e["per_g"] is None, e["per_g"] or 0))
    comparable = [e for e in entries if e["per_g"] is not None and e["currency"] == home]
    best = comparable[0] if comparable else None
    for e in entries:
        e["best"] = e is best
        e["times_best"] = (
            round(e["per_g"] / best["per_g"], 2)
            if best and best["per_g"] and e["per_g"] is not None and e["currency"] == home
            else None
        )
    notes = []
    if any(e["package_unit"] in ("uL", "mL", "L") and e["grams"] is None for e in entries):
        notes.append("Add the density to compare liquid packages per gram.")
    if any(e["currency"] != home for e in entries):
        notes.append(f"Prices in other currencies than {home} are listed but not ranked.")
    sites = [
        {"supplier": s.id and str(s.id), "name": s.name, "url": url}
        for s in Supplier.objects.filter(is_active=True).exclude(search_url="")
        if (url := s.link_for(compound))
    ]
    if not compound.cas and Supplier.objects.filter(search_url__contains="{cas}").exists():
        notes.append("Add the CAS number to search every supplier's catalogue.")
    return {
        "compound": str(compound.id),
        "currency": home,
        "mw": float(compound.mw) if compound.mw else None,
        "density": float(compound.density) if compound.density else None,
        "stock": stock(compound, groups),
        "sites": sites,
        "entries": entries,
        "best": best,
        "notes": notes,
    }
