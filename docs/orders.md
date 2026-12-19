# Reagent orders

Ordering follows the path from a request to a labelled bottle on the shelf. It is modelled on Open Enventory's order system: requests, central purchasing and cost centres.

```
draft → submitted → approved → ordered → partially received → received
              ↘ rejected (with reason; can be edited and resubmitted)     any open state (also partially received) → cancelled
```

| Step | Who |
|---|---|
| Request (draft, submit) | PIs, PostDocs, PhDs, students and technicians of the group |
| Approve / reject | The group's PI, or anyone with the **order approver** capability. A PI's own requests are approved automatically. |
| Place with supplier (PO number, expected date) | **Central purchasing** capability, or the group's PI |
| Receive | Purchasing, the PI, or anyone who can request |

- **Budgets.** Each group has **cost centres** (grants, accounts), optionally with a budget. An order that would exceed the remaining budget can only be approved with an explicit override, and the override is logged. This holds for automatic approvals too (a PI's own order, small orders, single-user set-ups): an order over budget waits for an approver unless the approver submits it with the override. A cost centre stays with its group: it cannot be moved to another group. The **Budgets** tab of the Orders page lists them; searching for "budgets" in the top search opens it directly (the address is `/orders?tab=budgets`, and `?tab=suppliers` opens Suppliers). On a phone, the order and budget tables scroll sideways inside the page.
- **Receiving** creates one inventory container per package. Each container gets its own barcode, plus the lot number, expiry date and storage location you enter, so labels can be printed straight away.
- **Re-order** from any container page: this creates a draft with the same product, supplier, catalogue number and package size.
- Every step is logged with the user, time and note. Orders also keep a full field history.

## Comparing prices
Every bottle page, and the order form once you pick a compound, has a **Prices** card listing every price CheMTlab knows for that compound, cheapest per gram first:
- **catalogue** prices people entered (shared across the institution);
- **paid**: what your groups actually paid in past orders;
- **bottle**: the purchase price of bottles bought outside the order system.

Each price is converted to **price per gram** (liquids through the density, moles through the molar mass) and **per mole**, so a 25 g bottle and a 2.5 L can are compared directly. The best price is highlighted, the others show how many times more they cost, and prices older than a year are marked *old*. Prices in other currencies are listed but not ranked.

- **Already in stock**: if your groups already have the compound, the card says how many bottles, how much, and where, before you buy more.
- **I need …**: type the amount for your reaction (mg, g, kg, mL, L, mmol or mol; volumes and moles are converted with the density and molar mass). CheMTlab works out the cheapest way to buy it from each supplier, mixing pack sizes (e.g. 1 × 1 L + 2 × 250 mL), shows the three best options with the amount left over, and starts the order in one click.
- **Purity**: for grades below 99.5% the price per gram of pure compound is shown as well.

**Search catalogues** opens each supplier's own search for the compound (by CAS number where the site supports it): Sigma-Aldrich, BLD Pharm, Fluorochem, TCI, Thermo Fisher (Alfa Aesar, Acros), Ambeed, abcr, Apollo Scientific, Carl Roth and Combi-Blocks. **Open all** opens them in one go. Combi-Blocks only shows prices after logging in.

To record prices quickly, select the size/price table on the supplier's product page, copy it, and use **Paste price table**: every line with a package size and a price ("25 g  € 18,50") becomes one price. A comma in a pack size is a decimal comma ("2,5 L" is 2.5 L) unless three digits follow it ("1,000 mL"). You can also **Add price** by hand. The cart button on any row starts an order with that supplier, catalogue number, package size and price filled in.

CheMTlab does not read prices from supplier websites automatically: they have no public price interface, prices depend on your institution's contract, and automated scraping is against most suppliers' terms.

**Administrators and purchasing staff** can add any supplier with a **search link** in the supplier list: `{cas}` or `{q}` (CAS number, or name when there is none) is replaced, e.g. `https://www.example.com/search?term={cas}`.
