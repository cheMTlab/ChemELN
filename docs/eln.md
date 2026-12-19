# Lab notebook (ELN)

## Structure
**Projects** group the **experiments** of a research group. Each experiment gets a notebook code made of the author's initials and a number (`AB-42`, no leading zeros). The code goes on labels, sample vials and the products the experiment creates.

## A synthesis, step by step
1. **New experiment** opens the new page straight away as a **draft** in your lab book, with the next code (`AB-12`; codes have no leading zeros, and older `AB-012` codes became `AB-12`). If you are in more than one research group you are asked which group it is for (the last choice is offered first). Name it on the page and fill in Goal, Project and Type in the large labelled fields under the title. While the draft is still empty, **Start from a template** fills in the title, procedure and reagent rows. A draft's code floats: when a draft is deleted the later drafts move down a number, and an experiment takes its final number when it leaves Draft.
2. **Draw the reaction** in the structure editor, or paste a reaction SMILES (`A.B>>C`). Reactants and products become rows of the stoichiometry table, with molar masses calculated by RDKit.
   - **Salts and ion pairs**: draw the ions side by side, with no "+" between them (for example anilinium and chloride). They stay one species: one row with the molar mass of the whole salt, and one molecule in the scheme. In a pasted SMILES, put them in brackets: `([NH3+]c1ccccc1.[Cl-]).CC(=O)Cl>>…`. A dot without brackets still means two separate molecules. In the reagent table such a row shows what it is made of under its name (for example `[C6H8N]+ Cl−`), and a warning when the charges do not balance (a counter-ion is missing or a charge is wrong).
3. **Set the scale** on the limiting reagent by entering its mass, volume or mmol. The first starting material (or the one carried over from the previous step) is marked *limiting*; choose **make limiting** on another starting material to change it. For every other row, type whatever you know: **equivalents, mmol, mass or volume**. CheMTlab works out the rest from molar mass, density, purity and molarity:
   - typing equivalents fills in mmol, mass and volume;
   - typing a mass, volume or mmol works out the equivalents. For example, "I weighed 276 mg of K₂CO₃" becomes 2.0 equiv;
   - for solutions, volume comes from molarity, e.g. "1.0 M in THF";
   - for solvents, the reaction concentration (limiting reagent / volume) is shown under the volume.

   Press Enter or click away to apply a value. Molar mass, density, concentration, purity, role and bottle are under the ⚙ button of each row.
4. **Take reagents from the inventory.** **Add** in each part of the table (starting materials, reagents, solvents) opens the inventory search:
   - search by name, CAS, formula, barcode or label code, or **search by structure**: draw it and look for the same or similar compound (similarity slider) or for every compound that contains the drawn fragment;
   - each bottle shows its structure, amount left, purity, supplier, status (and who is using it), expiry and where it is;
   - choose the role and equivalents, then **Add** as many bottles as you need; empty and finished bottles are hidden unless you ask for them;
   - not in the inventory? *Add it without a bottle* opens the plain form.

   Rows drawn in the scheme without a bottle have a **pick a bottle** link (also under ⚙): it opens the same search, already looking for that structure, best match first. Density, purity and molarity are filled in from the bottle.

   Hover a unit in the table (mmol, mg, mL) to slide it to µmol/mol, µg/g/kg or µL/L. The whole column switches, the choice is remembered, and amounts you type are read in the unit shown.

   The scheme follows the table. A new experiment already shows an arrow between empty *starting materials* and *product* boxes. Starting materials and products you add are drawn in, reagents and catalysts are written above the arrow (with their equivalents), and the solvent, temperature, time and atmosphere go under it, but only once you fill them in. Removing a row takes it out of the scheme. *Edit drawing* opens the same reaction, laid out on one line, and drawing it again keeps the bottles you picked without adding them twice.
   **Pick-up round.** Once the bottles are chosen, *Pick-up round* puts them on your phone (*Send to my phone*: it appears on the phone home and under the bell) or starts it here (*Start here*); the phone app can also start it from *Your experiments*. Each bottle gets its own card: what to take, its label code, building › floor › lab › cabinet and shelf, and the lab plan with the cabinet lit up and the way from the last stop. Swipe right (or tap *Picked*) and the bottle shows "in use by you"; swipe left (*Not found*) and it goes on the list at the end, with other bottles of the same compound and a *Mark missing* button. Scanning the label also counts as picked, and warns when it is the wrong bottle. *Undo* takes back the last swipe.

   When the lab maps are set up (cabinets drawn and linked to their inventory places, see [Lab maps](labs.md)), the cards come in the order that walks least: map by map (building, floor, lab), cabinets ordered by distance from where you come in (your own bench when it is on that map, else the door), bottles in the same cabinet together. Places with no map come last. Without maps the cards follow the reaction table.
5. **Bottles are booked out automatically.** As soon as a row has a bottle and an amount, that amount is taken out of the bottle and logged in its history. Change the amount and the booking follows; unlink the bottle or remove the row and the amount goes back. Once you enter what you really used (see *At the bench*), that is what is booked. The **Inventory** card shows how many bottles are booked; **Book out used amounts** only re-checks them (for example after a bottle was emptied elsewhere).
6. **Results.** Enter the isolated mass to get the yield, corrected for purity. Choose **To inventory** to register the product as a new barcoded container. Its lot number is the notebook code.
7. **Procedure, observations, work-up, conclusion.** Write these in free text.
8. **Attachments.** Upload NMR, MS, HPLC and other files. Each file is stored with its SHA-256 checksum.
9. **Sign.** The record becomes immutable. A colleague from the group then **witnesses** it.

## At the bench
The ⚙ button of each reagent row also records what really happened:
- **Mass actually used / volume actually added.** A badge on the row shows the deviation from the plan, e.g. "used 352 mg (+3 %)", and the equivalents actually used. The bottle is then booked for these values, not the plan.
- **Gross − tare** helper for weighing by difference.
- **How it was added**, e.g. "dropwise over 30 min at 0 °C".

Under the title, give the experiment a **reaction type** (Suzuki coupling, reductive amination, …) and an **outcome rating** (1–5 stars). Both can be searched later, e.g. all Suzuki couplings rated 4 or better. The **Literature** card in the sidebar keeps the DOIs and citations the procedure follows.

## Finding and comparing experiments
- **Hover** over an experiment code anywhere (lists, lab books, screening runs) to see its scheme, yield, conditions and rating without opening it. Hover over a screening campaign to see its runs, ranked by the first response, with the best result highlighted.
- **Search** (the list): text, lab book, status, signed or not, and a **structure search** drawn in the editor, with **Where**: anywhere in the reaction, in a product, or in a starting material or reagent. For example, `c1ccccc1-c1ccccc1` in a product finds every biaryl you made. **Ctrl/Cmd + K → Experiments using this substructure** opens the same search.
- From **Home**, **To sign** lists your finished experiments that are not signed yet, and **To witness** lists colleagues' signed experiments that wait for your countersignature.
- On the lab-book dashboard, tick two to six experiments and press **Compare**. Conditions, every reagent with its equivalents and amount, yields, ratings, characterisation and observations line up in columns. Rows that differ are highlighted, and the best yield is marked.
- On the lab-book dashboard, **Select ▾** ticks the experiments shown by what they are: everything shown, drafts, in progress, finished (completed or discarded), completed, discarded, did not work, signed, not signed, to sign, starred (any outcome rating), rated four stars or better, mine, my drafts; each shows how many it ticks. Manual ticks work on top. Switch on **Show all** to load every experiment of the lab book, project or filter at once, so **Select** and **Select All** reach all of them (the choice is remembered). **Delete ▾ → Delete the selected drafts / Delete all the drafts** deletes drafts only; experiments that left Draft keep their code and are part of the record.
- **Status dots** show where each experiment stands, on cards, in lists, on the experiment page, in printouts and in the trash: grey draft, blue in progress, green completed, red discarded. A green dot with a tick means signed. In Compare a completed experiment that did not work is orange. The colours follow the palette chosen in your account settings; with a colour-blind-safe or high-contrast palette every dot also carries a symbol (pencil draft, play mark in progress, tick completed, cross discarded, pen signed; a warning sign in Compare for an experiment that did not work), so colour is never the only cue. An experiment can be signed only once it is Completed or Discarded.
- Press **Ctrl/Cmd + K** anywhere to jump to an experiment code, a bottle (name, CAS or barcode), a screening campaign, a lab tool or any page.

## Multi-step sequences
Choose **Make it multi-step** (or **Add step**) under the reaction. Each step has its own scheme, conditions, reagent table and procedure.

- If a starting material of a step is the product of the previous step, CheMTlab links them. Its amount comes from the **isolated mass** of that product (or the theoretical amount until you weigh it), and it is marked *from step 1*. If you change the isolated mass of step 1, step 2 rescales.
- The **sequence overview** shows the whole route on one line: compounds numbered **1, 2, 3…**, with each step's reagents above the arrow and its yield below. It also gives the **overall yield**.
- Results list the intermediates and the final product, each labelled with its step.
- Steps can be renamed (e.g. "Boc deprotection") and removed. Step 1 cannot be removed.

## Schemes
Schemes are drawn as in ChemDraw. Every structure is drawn at the same bond length, with its compound number and name underneath. Reagents and catalysts (with equivalents) go above the arrow; solvent, temperature, time and atmosphere go below. A wide scheme scales down to fit the page. On a narrow screen it wraps instead of being cut off.

## Page layout
An experiment reads like a paper notebook page, from top to bottom: **Reaction & reagents → Procedure → Results → Data → Discussion**. Use the bar under the title to jump between sections. The sidebar always shows:
- **Summary**: scale, yield, isolated and theoretical mass, tags.
- **Safety check** (rule-based). It warns about:
  - pyrophoric or water-reactive reagents, especially when water is also present;
  - an oxidiser combined with flammable materials;
  - azides, diazo compounds, peroxides, polynitro compounds and isocyanates, detected from the structure;
  - CMR and acutely toxic substances;
  - extremely flammable solvents;
  - old bottles of peroxide formers;
  - high-temperature, cryogenic or pressurised conditions;
  - large scale.

  It also suggests PPE. It is a checklist aid, not a replacement for your risk assessment.
- **Inventory**: how many linked bottles have been booked out.
- **Record**: signature status, and **RO-Crate export**.

## Characterisation
Every product, intermediates included, has a characterisation panel. Values are saved when you leave a field. The common techniques are shown by default; **Add technique** brings in the rest:

| Technique | What CheMTlab adds |
|---|---|
| Appearance, mp, bp | |
| TLC | Rf, eluent and stain |
| ¹H, ¹³C, ¹⁹F, ³¹P, ¹¹B, ²⁹Si, ¹⁵N NMR | Frequency and solvent per nucleus. The ¹H integrations are checked against the H count of the formula, and ¹³C signals against the C count. Other frequencies are suggested from the ¹H one |
| HRMS | Choose the ionisation and ion ([M+H]⁺, [M+Na]⁺, [M+K]⁺, [M+NH₄]⁺, [M]⁺˙, [M−H]⁻, [M+2H]²⁺). The calculated m/z (electron mass included) comes from the product's formula, with the error in ppm (flagged above 5 ppm) |
| Elemental analysis | Calculated C/H/N/S from the formula; deviations above 0.4 % are flagged |
| Optical rotation, chiral HPLC/SFC (ee), UV-Vis, IR, LRMS, X-ray (CCDC), other | |

Each technique can be **linked to an uploaded data file**; spectra open in the viewer from there.

Under the fields, a **Supporting Information paragraph** is written in journal style as you type. For example: *Ethyl benzoate (3): Colourless oil (705 mg, 4.69 mmol, 94%). Rf = 0.45 (hexane/EtOAc 4:1). ¹H NMR (400 MHz, CDCl₃) δ … HRMS (ESI) m/z: [M + H]⁺ calcd for C₉H₁₁O₂ 151.0754; found 151.0756.* **Copy** puts it on the clipboard with superscripts, subscripts and italics, ready for Word. **Copy SI text for all products** does the same for every product of the experiment, in order, with compound numbers.

## Printing and PDF
- On an experiment, **Print / PDF** prints the page as it is. Its **▾** menu offers **Print, short** (two pages at most: header, scheme, the tables, procedure, products and yield; notes, reference, images and files are left out and very long texts are cut) and **Print, full record** (also notes, reference, analyses, images, attached files and signatures with their content hash).
- Only the experiment goes on paper: the menus, side bar, drawers and pop-ups of the app are never printed. Choose *Save as PDF* in the print dialog to keep a file of either version.
- **▾ → Download PDF (full record)** makes the full record as a PDF on the server, the same for everyone whatever the browser: header with status and outcome, scheme, reactants, solvents and conditions per step, procedure, notes, products with codes, yields and characterisation, screening variants, analyses, files with their SHA-256, comments and signatures with their hashes.
- **Several experiments at once**: tick them (or use **Select ▾**) on the lab-book dashboard, then **Print / PDF ▾**: Print short, Print full record, Download PDF of the selected. With a lab book open, **Download the whole lab book as PDF** adds a cover page (title, prefix, owner, group, number of entries) before its entries, oldest first. You only get the entries you are allowed to read.

## FAIR export (RO-Crate)
**Export RO-Crate** downloads a zip that contains:
- `ro-crate-metadata.json` (JSON-LD/schema.org). It describes the experiment, its author (with ORCID), every chemical substance (SMILES, InChIKey, CAS, amounts, yield, characterisation), the files and the licence (CC BY 4.0);
- the full notebook record as JSON, with the signature hashes;
- the RXN file;
- every attachment.

It can be uploaded to Zenodo, the Chemotion Repository or any other RO-Crate-aware repository.

## Signatures and integrity
- Signing stores a SHA-256 hash of the experiment's content in an append-only **signature ledger**. Each ledger entry includes the hash of the previous one (a hash chain).
- **Verify signatures** recomputes the hash. Any change made behind the application's back, for example directly in the database, shows up as "content has changed".
- After signing, only status, tags, project and completion date can change. Corrections go in as **addenda**: comments marked as such, with the author and time.
- Use **Repeat / scale up** to start a new draft from a signed experiment. The copy keeps a reference to the original.

## Reaction cost
The **Reaction cost** card in an experiment's sidebar adds up what the reagents cost, and the cost per gram of product (isolated mass when entered, otherwise the theoretical mass of the last step).
- Each reagent uses the price of the bottle you actually took when it has one; otherwise the cheapest current price CheMTlab knows for the compound (catalogue, past order or bottle). Hover a line to see the amount, the price per gram and where the price came from.
- Drawn reagents that are not linked to a bottle are matched to the compound with the same structure (InChIKey).
- Intermediates carried over from a previous step are not counted; solvents are, because at scale they often dominate.
- The biggest cost driver is named, and each line shows its share. Reagents without a price have an **add a price** link.
