# Reaction screening & optimization

A **campaign** optimises one reaction. It works for manual vials, HTE plates, flow reactors and robots.

1. **Variables** are what you change:
   - continuous ranges, such as temperature, time or catalyst loading;
   - discrete numbers, such as equivalents;
   - categories, such as solvent, base or ligand.
2. **Responses** are what you measure. Each response has a goal: maximise, minimise, hit a target (give the target value), or only record. Responses also have weights (0 or more). Typical choices are yield, selectivity, cost, E-factor and ee.
3. **Design.** CheMTlab can generate:
   - a full factorial;
   - a Latin hypercube, a space-filling first screen that scales to many variables;
   - centre-point replicates, to measure noise;
   - one factor at a time;
   - random points.

   The run order is randomised. For HTE campaigns, runs are assigned to wells (A1, A2…) across as many plates as needed.
4. **Runs.** Enter results in the grid, paste them from Excel (see below), or import a CSV (comma, semicolon or tab separated) with a `run` (or `well`) column and one column per response. *Export CSV* gives the run list for a robot, Excel or Python. Each run can record the inventory **lot barcodes** it used, so lot-to-lot effects become visible.
5. **Analysis** comes in two layers:
   - *Plain language*. For example: "Temperature: optimum near 82 °C", "Solvent: best choice EtOH/H₂O", "Raising Pd loading from 0.5 to 5 mol% increases yield by about 11 %", plus whether variables interact.
   - *Expert details*. Model terms, coefficients, standard errors, t-values, R², adjusted R², Q² (leave-one-out) and RMSE, with plots of effects and of predicted vs measured values.

   - *Progress chart*. Every finished run in run order as a bar (green when it set a new best), with a step line for the best result so far. "Best" follows the goal: highest, lowest, or closest to the target. Failed runs are marked ✗ on the axis. The plain-language list says when the latest run set a new best, and when the search has levelled off: no gain larger than 1 % of the observed spread in the last 5 runs, or the last 30 % of runs if that is more, once there are 8 finished runs.

   The model grows with the data: linear, then quadratic, then two-way interactions. It always keeps at least 3 residual degrees of freedom.

   Only finished runs (status *done*) are used. If you add a variable after some runs are done, those runs have no value for it and are left out of the models until you fill it in; the analysis says how many were left out.
6. **What next?**
   - CheMTlab suggests diverse runs with the best predicted combined goal (weighted desirability across responses). It adds one run in the most uncertain region, to learn rather than to win.
   - **Add to runs** adds exactly the suggestions shown. In an HTE campaign they go into the next free wells.
   - *What if…?* predicts any condition, with a 95 % range.
   - Anything outside the tested region is clearly flagged as **extrapolation**.

## Entering results from Excel
- **Paste into the table.** Copy a column (or a block) of results in Excel, click the first result cell and paste. Values fill down the runs in the order shown, and across the responses to the right. Empty cells change nothing.
- **Paste from Excel** (button above the runs table) takes a block with a header row, such as an export from your HPLC software. Each column is matched to *Run #*, *Well*, *Plate* or a response by its header; change any column that was guessed wrong. CheMTlab remembers your choices for those headers, so the next paste from the same sheet maps itself. **Check** shows what would change and any problems before you **Save**.
- Numbers may use a decimal comma (`85,5`) and may carry a `%` sign.

### Checks
Every result is checked as it is entered. Problems show above the runs table and as a coloured outline on the cell (hover for the reason).

| Check | Level | What happens |
|---|---|---|
| A percentage below 0 or above 110 %, or text that is not a number | **impossible** (red) | Kept, so you can see and fix it, but left out of every model |
| A percentage between 100 and 110 % | check (yellow) | Used. Often a calibration or weighing issue |
| Yield higher than conversion (responses named "yield" and "conversion…") | check | Used. The mass balance is off |
| A result far from what the model predicts for those conditions (more than 3.5 standard deviations, model fitted without that run) | check | Used. A typo, or a real surprise worth repeating. Needs at least 8 finished runs |
| A run marked done without a value for a goal | check | Nothing to use yet |

## Failed runs
A run that did not work is data, not a gap. Set its status to **failed** and pick a reason (no conversion, decomposition, insoluble, exotherm, side product only, set-up error) or type your own.

- If you measured something anyway (say 3 % yield), that value is used as it is.
- Otherwise the run counts as the **worst plausible result** for each goal: 0 for a maximised response such as yield, the worst value seen so far for a minimised one (cost, E-factor), and the value farthest from the target for a target goal. "Only record" responses ignore failures.
- The models, *What next?* and the Bayesian method all learn from this, so they steer away from conditions that failed. The analysis says how many failed runs were counted and at what value; in the expert view they show in red on the predicted-vs-measured plot.
- A suggestion or a *What if…?* prediction close to a failed run (same choices, numbers within about 15 % of their range) carries a **near a failed run** warning with the run number and reason.
- *Best so far* and the colouring of the runs table use measured runs only. Failed runs and their reasons are included in the CSV export.

## Screening a reaction from the lab book
**Screen this reaction** on an experiment lists everything a chemist might change, grouped by component:

- **Conditions:** temperature, time, concentration (the solvent volume is set from the scale), atmosphere.
- **Every reagent, catalyst, ligand, base and solvent:**
  - *what it is*: pick alternatives from the inventory (bottle, amount and location are shown), type a name, or add **none** to run without it;
  - *how much*: an equivalents or loading range.

  Each option can carry its own equivalents, e.g. Pd(OAc)₂ at 5 mol % but Pd₂(dba)₃ at 2.5 mol %.
- **Screen an extra component:** an additive, co-catalyst or co-solvent that is not in the reaction yet, usually with "none" as one option.
- **Custom variables:** anything else (stirring rate, light source, vessel, order of addition). These are recorded but do not change the experiment.

Turning a run into a lab-book entry applies exactly those settings: the right bottle, its equivalents, the solvent volume for the chosen concentration. Components set to "none" are left out.

### Materials
The **Materials** tab adds up what every planned or running run needs, per substance: mmol, mass or volume, plus a margin for losses (10 % by default). You can also enter a different scale per run. Each substance is compared with the available bottles you can see and marked *enough* or *short*, with **Order** one click away. If the stock is a liquid and the density is unknown, CheMTlab says so instead of guessing.

## Bayesian optimisation
In *What next?*, switch the method to **Bayesian optimisation (GP + EI)**. A Gaussian process (RBF kernel, length scale and noise fitted by maximum likelihood) learns the combined goal from every finished run. Expected improvement then picks the next runs, balancing the predicted best (*exploit*) against regions the model knows little about (*explore*).

- Batches use the "kriging believer" strategy, and runs in a batch are kept apart, so a plate does not fill with near-identical wells.
- Each suggestion shows its predicted desirability ± σ and its expected improvement.
- The response-surface model works best for 2–3 variables with clean data. The Bayesian method works best for 4 or more variables, noisy data, or many categories.

## Robot export
The **Robot** tab turns the run list into pipetting instructions:

1. Set the final volume per well and the scale (µmol of limiting reagent).
2. For each variable, say how it is dispensed:
   - *Equivalents* from a stock (mM) at a rack position;
   - a *Final concentration*;
   - *One stock per choice*, for categories such as solvent or base;
   - *Set per plate*, for temperature or time. These cannot be pipetted, and CheMTlab warns if they vary within one plate.
3. CheMTlab computes every transfer, fills each well to volume with solvent, and lists how much of each stock to prepare (with 10 % dead volume). It warns about volumes below 1 µL and about overfilled wells.
4. Download a **worklist CSV** (for any liquid handler) or a ready-to-run **Opentrons protocol** (Python, API 2.15).

The remaining phases (time courses, flow mode, closed loop) are in [the M4 design](roadmap/m4-optimization.md).


## Compact campaign page
A campaign opens with a summary strip (runs done, the variable ranges, the best result so far, with its conditions on hover) and only the section you are working on: **Variables & goals** for a new screen, **Runs** afterwards. Every other section (design, plate map, analysis, what next, materials, robot export, relationships) stays closed, showing a one-line summary, until you click it. The forms to add variables and responses also open only when you ask for them.

In the runs table, each result is shaded green by how good it is for that response's goal (higher for maximise, lower for minimise, closer for a target), and **Best … first** sorts the runs by the main response, so the conditions that worked are at the top.
