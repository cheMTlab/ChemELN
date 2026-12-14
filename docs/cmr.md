# CMR exposure record

EU Directive 2004/37/EC (as amended in 2022) requires employers to keep a record of every worker who handles category 1A/1B **carcinogenic, mutagenic or reprotoxic** substances, and to keep it for 40 years. CheMTlab already knows who ran which reaction with which bottle, so it builds this record for you. Open it under *Lab Management → CMR exposure record*.

## What is counted
- **Experiment rows** (reagents, solvents, catalysts, products) whose compound carries one of these hazard statements:
  - category 1A/1B: H340, H350 or H360 (including H350i and H360F/D/FD/Fd/Df);
  - category 2 (suspected): H341, H351 or H361. These are shown too and can be switched off.

  The amount is what was actually used if recorded, otherwise the planned amount (or the isolated mass for products).
- **Withdrawals from bottles** of such compounds made outside experiments, for example rinsing or making a stock solution. Withdrawals already booked through an experiment are not counted twice.

Hazard statements come from the compound record (filled in from PubChem or by hand), so keep them complete.

## Who can see what
- Everyone can see their own record.
- PIs and group admins can see the records of the people in their groups.
- Instance administrators and people with the *safety officer* capability can see everyone's.

## The page
- **People list** (if you can see more than yourself), sorted by category 1 handlings in the last 12 months.
- **Period:** 3 months, 12 months, 5 years, all, or custom dates.
- **Summary:** handlings, days with exposure, category 1A/1B handlings, different substances.
- **One card per substance:** category, effects (carcinogenic, mutagenic, reprotoxic), H statements, total amounts, first and last date.
- **The full list,** linked to each experiment, with conditions, bottle and location.

**Print** produces a clean page with signature lines for the employee and the safety officer. **CSV** downloads the same data for the safety office's archive.

API: `GET /api/safety/cmr-report/?user=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD&cat2=1&export=csv` and `GET /api/safety/cmr-people/`.

People who have left (deactivated accounts) stay in the record for as long as it must be kept. They are marked *left* in the people list, which only shows them if they ever handled a CMR substance.
