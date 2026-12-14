# Using the inventory

## Concepts
- **Compound**: a substance, shared by the whole instance. Structures are canonicalised with RDKit, and the InChIKey prevents duplicates. Substances without a structure (mixtures, Celite) are allowed.
- **Container**: a physical bottle or vial with its own barcode (`CT…`), amount, group, owner, location, supplier, lot and dates.
- **Location**: a tree. *Site › Building › Room › Cabinet › Shelf* (also fridge, freezer, glovebox, box). A location can list allowed **storage classes**; a container stored where its class is not allowed gets a warning.

## Managing locations
**Locations** (under *Inventory* in the top bar or the menu) shows the tree; click a place to open what is inside it, or search by name, path or barcode.
- **Add a place** at the top, or *Add a place inside* from a place's **⋯** menu (the kind is suggested: a shelf inside a cabinet, a cabinet inside a room).
- **Edit or move**: name, kind, group, where it sits (*Inside*), allowed storage classes, temperature, barcode and notes. Moving a place moves everything inside it; a place cannot go inside itself.
- **Delete** only works on an empty place: nothing inside it and no bottles (binned or disposed bottles do not count).
- Who: administrators and **inventory managers** manage every place and add sites and buildings; a group's **PI** manages the group's places and adds places inside them. Everyone else reads the tree.
- **On the map**: a place drawn on a [lab map](labs.md) shows an *on map* badge; *Show on the map* walks you there. Lab managers also get *Place on a map* (opens the right lab map ready to drop it) and *Unlink from …*.

## Who can do what
| | Viewer | Member | PI / group admin | Instance admin |
|---|---|---|---|---|
| Find containers (whole instance*) | ✓ | ✓ | ✓ | ✓ |
| Add / use / move containers of the group | | ✓ | ✓ | ✓ |
| Add compounds | | ✓ | ✓ | ✓ |
| Create cabinets/shelves in the group's rooms | | | ✓ | ✓ |
| Create sites, buildings, shared rooms | | | | ✓ |
| Delete records | | | | ✓ (others mark containers "disposed") |

\* Set `CHEMTLAB_INVENTORY_VISIBILITY=group` to restrict searching to the user's own groups.

## Everyday tasks
- **Find:** type a name, CAS number, formula or synonym. You can also *scan a barcode* (USB scanners act as a keyboard) or type a bottle's short code (the bold *C06-3*) to jump straight to that container. *Draw structure* runs a substructure or similarity search; a similarity search lists up to the 200 closest bottles, best first, on one page.
- **Filters from a link** (a place's "12 containers", a lab-map cabinet, a received order) are shown above the list as *Showing only: …*; click × to remove one, so a new search covers the whole inventory again.
- **Add:** *Add container* → find the compound here, look it up in PubChem (if your admin enabled it), or draw it. Then fill in the amount, location and supplier details. Labels print straight away.
- **Not in the inventory?** When the reagent picker of an experiment or the *Structure search* finds no bottle of a compound, a *From PubChem* card shows it as PubChem knows it: name, CAS, formula, molar mass, density, melting and boiling point, flash point and hazards (only with external lookups on; only the search term is sent). From the experiment you can add it to the reaction without a bottle, with molar mass and density filled in, so the stoichiometry works straight away. *Register a bottle of it* opens *Add container* with the lookup already done.
- **Use:** on the container page, enter the amount used in any compatible unit (e.g. 250 mg from a 1 g bottle). Empty containers are marked automatically.
- **Find it:** on the container page, *Show on map* walks you through the [lab maps](labs.md) to the building, floor, lab and cabinet where the bottle is.
- **Labels:** select containers and choose *Print labels*: a 62 × 29 mm label printer roll, or A4 sheets of 3 × 7 (Avery L7160-compatible).
- **Import:** CSV or SDF. *Check file* first: nothing is saved, and every problem row is listed (an unknown unit, an amount that is negative, not a number or too large, a CAS number that fails its check digit…). The import is all-or-nothing.

## Dashboard alerts
Expired, expiring within 30 days, peroxide formers opened more than 6 months ago, low stock (10 % or less left), and storage-class conflicts.

## History
Every change to compounds, locations and containers is recorded with the user and time (visible in Administration → *History*). Each container also has a readable activity timeline.


## Physical properties
Each compound can store its **melting point** (range), **boiling point** (with the pressure, if not atmospheric), **density**, **refractive index n20/D**, **flash point** and **solubility**. With external lookups enabled, the PubChem lookup fills these from the "Experimental Properties" section:
- the most consistently reported melting point;
- the boiling point at atmospheric pressure when available, otherwise at the reported reduced pressure;
- the lowest flash point (the conservative value).

The source is recorded. You can edit the values on any bottle page.

Where they are used:
- **Reagent table:** bp and mp are shown under the name, and a badge flags flash points below 23 °C.
- **Characterisation:** your measured mp or bp is shown next to the literature value (*lit. 121–122 °C*).
- **Safety check:** warns when the reaction temperature is above a component's boiling point (unless the conditions say reflux, sealed tube, microwave or autoclave) or above its flash point.

## Weighing a bottle
Enter the **tare** (empty bottle) once. After that, put the closed bottle on the balance and type the gross mass. CheMTlab sets the amount left (for liquids, through the density) and logs it in the bottle's history. Each bottle also has a **compartment** (shelf, box, rack position) shown next to its location.

## Searching by structure
- **Adding a bottle**: type a name, a CAS number or a **SMILES** (a SMILES searches by substructure), or **Draw structure**. A drawn structure that is already in the inventory is picked directly. Otherwise CheMTlab shows similar compounds you already have, so nothing is entered twice, and looks the structure up in PubChem (if external lookups are on) to fill in the name, CAS number, hazards and physical properties.
- **Top search bar and Ctrl/Cmd+K**: type a SMILES (Enter searches bottles by substructure), or click the hexagon button to draw a molecule. You can then open bottles containing that substructure, bottles with similar structures, or experiments that use it.

## Structure search everywhere
**Structure search** (in the *Chemistry* menu, or *Search this structure everywhere* in the Ctrl/Cmd+K finder) looks for one structure in the inventory, the lab books, screening campaigns, plates & assays and your own calculations, showing only what you are allowed to see.
- Type a SMILES, a CAS number or a name, or draw the structure.
- **Exact**: the same compound (by InChIKey); stereoisomers are listed too, marked "stereo differs".
- **Similar**: Tanimoto similarity of Morgan fingerprints, above a threshold you choose (60 % by default), best first. A compound that contains the drawn structure scores at least the share of its heavy atoms the drawing covers (at most 95 %; only the same compound scores 100 %). Tanimoto alone scores small molecules badly: benzene against phenol is only 27 %. With this rule phenol scores 6/7 = 86 % and benzaldehyde 75 %, while compounds without the drawn part keep their Tanimoto score.
- **Contains**: everything containing the drawn fragment (SMARTS work too).

## Changing many bottles at once
Tick bottles in the inventory list (the box in the header selects the whole page; the selection is kept across pages and searches), then use the bar that appears:
- **Change status**, **Move** or **Status and place**, with an optional note saved in every bottle's history;
- **Print labels** for the selection.

The same rules apply as on each bottle's page: anyone can set a status, only the owning group's members move a bottle. Bottles that cannot change are listed afterwards and stay selected.
