# Lab books, cloning and screening a reaction

## Lab books for every researcher
Each researcher writes in their own **lab book**. Entries are numbered with the book's prefix, for example `MR-1`, `MR-2` (a book can start at another number).

- **Setting up a student**: PIs, IT technicians and user managers choose **Lab books → New lab book / student**. One step does three things:
  - creates the account, if it does not exist yet, with a temporary password that is shown once;
  - adds the person to the group with the chosen role;
  - opens their lab book.
- **Who can write**: only the owner and the group's PI.
- **Who can read**: the group's PIs, PostDocs and PhDs, or only the owner and PIs if the book is set to *private*. Students read their own book and the entries of the projects they are assigned to.
- **Supervised students**: on a project where the student has a supervisor, a draft experiment can be started only after the supervisor (or the PI) approves the procedure ([Project Organizer](project-organizer.md)).
- **About this lab book**: on a lab book's dashboard (also where an old `/labbooks/…` link lands), **About this lab book** shows its entries, how many are signed, its screening campaigns and the best yield. Who manages the book edits its description, who reads it (the group, or private) and archives it there.
- **A PI of several groups** chooses the group of a new lab book.
- **When a student leaves**: archive the book. It becomes read-only and stays in the institution's record.
- **Printing lab books**: on **Lab books**, tick one or more books (or **Select All**), then **Print ▾** (short, two pages at most per entry, or the full record) or **Download PDF** (always the full record). Each book starts with a cover page (title, prefix, owner, group, number of entries), then its entries oldest first, each on a new page. Inside a book, **Print / PDF ▾ → Download the whole lab book as PDF** does the same for that book. You only get the entries you are allowed to read. **Export (JSON)** is unchanged and is the file to move a book to another CheMTlab.

## Cloning a reaction
On an entry, **Clone** offers:
- **Repeat exactly**: same reagents, amounts, conditions and procedure. Results, attachments and signatures are not copied.
- **Repeat with changes**: a scale factor; new temperature, time, atmosphere or solvent; new equivalents for any reagent; or a reagent replaced by another compound.
- **Series**: one new entry per value of a single parameter, for example temperature 40/60/80/100 °C.

Every clone links back to its parent ("cloned from MR-3").

## Screening a reaction from the lab book
**Screen this reaction** suggests variables from the entry: temperature, time, the equivalents of each reagent, catalyst loading and solvent choice, with ranges around the current values. Then:
1. Choose the variables and their ranges.
2. Choose the responses: yield, selectivity, ee, cost, E-factor…
3. Choose the design.

The campaign belongs to the lab book. Each run can become an entry with its own settings (**→ entry**), so the notebook holds the full record of every run.

The **Relationships** tab of a campaign shows automatically:
- **Interactions**: for every pair of variables, how much the effect of one depends on the other (partial F-test of A×B, shown as a heatmap). Linked variables must be optimised together.
- **Confounding**: whether two variables were changed together in the design, so their effects cannot be told apart.
- **Trade-offs**: correlation between responses, for example when a higher yield goes with a higher cost.
