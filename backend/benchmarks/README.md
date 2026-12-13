# TS-finder benchmark

115 reactions, polar to radical, run through the whole Find a TS chain (scan → P-RFO TS →
quasi-IRC → bond check → keep-complex when needed → the next step from an intermediate).

| Family | Cases | What is tested |
|---|---|---|
| SN2, SN1, E2 | 21 | ion–molecule complexes, ionisation in water (ALPB), competing SN2/E2 |
| [2+1], insertion | 16 | singlet and triplet carbenes, dihalocarbenes, C–H insertion, 2D maps |
| [2+2], [3+2], [4+2] | 30 | concerted, asynchronous and stepwise cycloadditions, dipoles, ketenes |
| pericyclic | 8 | Cope, oxy-Cope, Claisen, electrocyclisations, retro-ene |
| 1,2-shifts | 7 | H and Me shifts in cations and carbenes |
| HAT, XAT, radical addition | 24 | doublet radicals, 1,5-HAT, Giese additions |
| rotation | 9 | amide, biaryl and alkane barriers |

```
python benchmarks/run.py --scratch DIR --worker 0 --of 4   # one per worker; each its own sqlite
python benchmarks/run.py --scratch DIR --only "Cope" "SN2"  # a few cases
python benchmarks/analyse.py DIR [--all]                    # grade
```

Run with `CHEMTLAB_XTB` pointing at xtb 6.x. Each worker uses a scratch database in DIR, never
the development one. The finder runs inline, so the spare candidate (thread workers only) is
covered by the unit tests, not here.

## Results (GFN2-xTB, December 2026)

| Run | Passed | Notes |
|---|---|---|
| Baseline | 84/115 | before the fixes below |
| After the first fixes | 98/115 | SCF rescue, broken scan points dropped, same-side saddles rejected, 1,2-shift scan ends, keep-complex from the start structure |
| Final | 103–105/115 | symmetry-equivalent atoms, tblite SCF failures rescued, sides judged once, TS above the scan rejected, early stop of lost TS runs |

Two cases (CCl₂ + ethylene 1D, hexatriene electrocyclisation) pass or fail from run to run:
xtb's parallel arithmetic changes the path the optimiser takes.

Most of the cases still failing are flagged, not missed: the search reports a different reaction
from the one picked, which at this level is often what GFN2-xTB does:
- H abstraction instead of addition (HO· and CF₃· + ethylene);
- HCl loss from chloro(methyl)carbene;
- ozonide fragmentation;
- ring closure in the 1,5-HAT of the pentoxyl radical;
- dichloroketene + ethylene going stepwise.

Others have no barrier at this level (Cl· + CH₄), and the 1D Cope scan gives no saddle (the 2D map
finds it in 5 steps). One flag case (E2 vs SN2 with Cl⁻) is not noticed.

Where the time went, and what changed it:
- **Rejected TS attempts** used 38% of the baseline compute. Most had slid into a minimum and ran
  to the 120–150 step cap. They now stop after 30 steps without negative curvature: the median
  rejected run fell from 120 to 50 steps.
- **Duplicate retries**: both IRC sides finishing together judged the TS twice and started two
  retries (one case ran ten rescue attempts). Fixed.
- **SCF failures** were repeated at every step of a TS optimisation. Once one step needs the
  rescue settings, the rest of that optimisation now uses them.

# Twenty-category benchmark (December 2026)

Every computational workflow of the Studio on one set: 84 barriers in 15 reaction categories
through **Find a TS**, and five property categories through their own pages.

| Part | Script | What runs |
|---|---|---|
| Barriers | `run_twenty.py` | each case searched at GFN2-xTB and at GFN1-xTB; the GFN2 TS, complex, product and reactants re-scored with OMNI-P3x and g-xTB single points (closed-shell only) |
| Properties | `props.py` | S1-T1 gaps and UV-Vis (excited states: sTDA-xTB, excited-state g-xTB ΔSCF, OMNI-P3x), redox potentials (photocatalyst profile), pKa (isodesmic, water), BDEs, CREST and OMNI-P3x optimisation checks |
| Report | `report_twenty.py DIR` | markdown tables, errors against the references, agreement with OMNI-P3x |

New cases (`cases_more.py`): identity SN2 with W1' references, photochemical [2+2] on T1
(stepwise) and S1, enolate aldol and Michael additions in THF, Ireland-Claisen, more
electrocyclic reactions, and pyramidal inversion of sulfoxide radical cations. References
carry their kind (ΔE‡, ΔH‡, Ea, ΔG‡) and source; values marked "unchecked" are textbook
numbers not looked up again.

```
python benchmarks/run_twenty.py --scratch DIR --backend PATH --worker 0 --of 4
python benchmarks/props.py --scratch DIR --backend PATH
python benchmarks/report_twenty.py DIR > report.md
```
