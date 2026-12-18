# Comp-chem studio

**Chemistry → Comp-chem studio**:
- **Input**: draw in the editor, or paste. In ChemDraw, select the structure and press Ctrl/Cmd+C, then paste into the box. CDXML, molfile, SMILES and InChI are recognised automatically.
- **Identifiers**: canonical, isomeric and Kekulé SMILES, InChI, InChIKey, formula, molar and exact mass, logP, TPSA, H-bond donors and acceptors, rotatable bonds. Each one has a Copy button.
- **3D geometry**: RDKit ETKDGv3 generates several conformers and MMFF94 (or UFF) optimises them; the studio keeps the lowest-energy one. You can download it as XYZ or SDF.
- **ORCA input**: method (r2SCAN-3c, B97-3c, B3LYP-D3BJ, ωB97X-D3, DLPNO-CCSD(T)…), basis set, task (SP, Opt, Opt Freq, OptTS, NMR), CPCM solvent, cores and memory.
- **Gaussian input**: method, basis set, task, D3(BJ) dispersion, SMD solvent, `%nprocshared`, `%mem`, `%chk`.
- **Charge and multiplicity** come from the structure (formal charges, radicals), and you can override them.

## Layout
- **Top:** the editor, the paste box and the identifiers. The paste box takes an **XYZ file** too (paste it, or **Import file**): its coordinates are used exactly as given for every calculation, and the bonds are worked out from the distances. For an ion, set the charge first or write `charge=1` in the XYZ comment line. The stereo / radical panel sits under the editor.
- **Calculations card** (always visible), with these tabs:
  - **Find conformations**: conformer search, opt, freq, single points, scans, rotational barriers.
  - **Find a TS**.
  - **Find a property**: a guided list, from instant descriptors (logP, TPSA, solubility, drug-likeness) to logP and pKa with xtb, BDEs, excited states and UV-Vis (with OMNI-P3x), redox potentials.
  - **DFT inputs**.
  - **Your calculations**.
  - **View outputs**: drop output files to see what is in them; nothing is saved.
  - **Methods**.

The tabs that need a structure say so. They also work from a geometry taken from any finished calculation (**Use → Start a new workflow from here**).

The charts (energy profiles, scan and rotation curves, spectra, 2D scan maps, the bonds highlighted in Find a TS) use your **palette**, picked with the section colours under **Account settings**. Colour-blind safe and high-contrast palettes are there, with line styles and markers if you want them; see [Plot](plot.md#colours-for-colour-blind-readers-too).

## Conformer search without CREST
**Conformer search (xtb)** is the default template in *Find conformations*. It works where CREST is not available, for example on Windows:
1. Sampling uses two rounds of RDKit ETKDGv3. The second round runs without ETKDG's torsion preferences, so amide, ester and enone rotamers are sampled too. The configuration is kept throughout.
2. An MMFF94 pre-screen picks the lowest candidates (20 by default, up to 60).
3. Each candidate is optimised with xtb (GFN2 by default).
4. Duplicates are removed by energy and a symmetry-aware RMSD.
5. Conformers within the energy window (6 kcal/mol) get Boltzmann populations at 298 K. Any conformer whose configuration changed is dropped.
6. The next step (opt + freq) starts from the global minimum.

Expect about 30 s for a small flexible molecule. The search is less exhaustive than CREST's metadynamics, so use CREST, where installed, for large or macrocyclic systems.

## DFT inputs from any geometry
The **DFT inputs** tab (for the drawn structure or a chosen geometry) and every calculation's detail view have the same generator:
- ORCA or Gaussian.
- Functional, written as each program spells it (M062X in ORCA and Gaussian), with dispersion matched to it (D3BJ; D3ZERO/GD3 for M06-2X; none for ωB97X-D, MN15 and the composites). Composite methods (r2SCAN-3c, ωB97X-3c…) carry their own basis. Minnesota functionals (M06-2X) get ORCA's finer grid (DefGrid3), which keeps their frequencies free of spurious small imaginary modes.
- Basis set, CPCM or SMD solvent, cores and memory.
- Task: Opt + Freq, OptTS + Freq (exact Hessian at the start), IRC, single point, TD-DFT, NMR.
- Open shells become UKS / U-functional automatically (UHF for DLPNO-CCSD(T)). TD-DFT asks for triplets (ORCA) or the 50-50 singlet/triplet split (Gaussian) only from a closed-shell molecule.
- DLPNO-CCSD(T) is always a single point (ORCA has no gradients for it): optimise with DFT first. The IRC computes its starting Hessian once.
- ORCA's `%maxcore` is 75% of the memory, shared by the cores; Gaussian's `%mem` is 85% of it, in whole MB. Titles are kept on one line (an empty Gaussian title becomes "CheMTlab structure"), and only the element and x, y, z of each atom are written.
- **Check before running** warns when the charge and multiplicity cannot fit the number of electrons, when there is too little memory per core (under 1500 MB for frequencies, TS or coupled cluster; aim for 2000–4000), and when a task was changed (DLPNO as a single point).

A TS calculation pre-selects OptTS, and the xtb solvent is carried over.

## Lab book
**Add to lab book** links a calculation, together with its whole workflow or reaction, to one of your experiments. The experiment page then lists it under **Calculations**, with energies, imaginary frequencies, the method and XYZ downloads, and everyone who can read the experiment sees it. Signed experiments cannot get new links.

## Stereochemistry, conformations, radicals and charges
After **Convert** or **Use drawing**, a panel shows the structure with atom numbers and CIP labels. It lists every stereocentre (R/S) and every stereogenic double bond (E/Z), using RDKit's new CIP labeller.
- **Conformations a SMILES cannot hold** are read from your drawing and can be flipped with one tap:
  - **s-cis / s-trans** of dienes, enones, enals and other conjugated single bonds;
  - **Z / E** of amides and esters (Z = C=O and the N/O substituent on the same side: the usual "trans" peptide and the s-cis ester).

  They are kept in the 3D geometry (torsion-restrained MMFF) and checked after the first optimisation. A conformer search explores them freely.
- **Radical ion or triplet:** one tap sets charge ±1 with multiplicity 2, or a triplet, without touching any hydrogen. This is the state after a SET oxidation or reduction, or an excitation. If the drawing already has a radical, the buttons follow the electron count: the ions become closed-shell (multiplicity 1) and the higher spin state is a quartet. Drawing or pasting a different molecule goes back to its own charge and multiplicity.
- **Atom radicals** (one H fewer) and carbenes/nitrenes (tap twice) are written to the editor without an explicit valence, so Ketcher shows a plain •CH₂, not a valence label.
- **Undefined stereo is flagged in orange.** Otherwise the 3D embedding would pick one isomer at random, and the energies would belong to it. One tap on R/S or E/Z fixes it, and the other centres are kept.
- **Radical •**: pick an atom and tap it. One hydrogen is removed, one unpaired electron is added, and the multiplicity follows (an open-shell calculation is suggested). Tap again to remove it.
- **+ / −** set a formal charge on that atom; hydrogens follow its valence (for example an alkoxide, or an ammonium ion).
- Every change goes back into the drawing, so the editor, the SMILES and the calculations always agree.
- **After each calculation** (optimisation, opt + freq, CREST), the optimised geometry is checked against the intended R/S and E/Z labels. An inverted centre or an isomerised alkene shows as a red alert in the job. Transition states, complexes and products are not checked, because they are meant to differ from the drawn reactant.

## How calculations are labelled
Every calculation of one reaction carries the same reaction id, whether it came from **Find a TS** or from **Two reactants (A + B)**. In **Your calculations**, each reaction is one card with a coloured edge. The chips are ordered along the profile and coloured by what each one is:
- **Reactant** (blue): optimised alone, the zero of the profile.
- **Scan** (grey).
- **Reaction complex** (cyan).
- **TS** (red). A rejected TS guess is shown struck through.
- **Product** (green).

Every calculation also has a full name, shown when you hover a chip, on the calculation drawer and in every "pick a calculation" list: what it is, formula with charge, atom count, multiplicity, minimum or number of imaginary frequencies, and the date. For example "third step — Product · C₁₈H₂₁O₃S₂⁺ (44 atoms) · minimum · 12 Dec 16:28". The pickers list every finished structure, not only the newest ones.

The two downhill optimisations from a TS are named reaction complex and product once both finish. **Energy profile** opens the ΔG/ΔE diagram for that reaction.

### Hiding and combining points in a profile
Every energy profile (a TS search, A + B, or an energy scheme) has **Hide or combine points**:
- tap a species to hide it, for example the reaction complexes, and tap it again to show it;
- **Combine species…**: tick two or more species, such as two reagents or two products, and name the level. Their energies are added up into one level ("A + B"). A combined level should hold the same atoms as the other levels, or the comparison means nothing. The × on a combined level splits it again;
- **Reset** shows every species as built.

Energies are always given relative to the first level shown. If you hide the first point, or combine the reagents, the zero moves with it. The choice is saved with the profile, so it is the same on every device. The picture and table export, and the energy scheme, show the profile as you set it.

### Calculation numbers and structure codes
Every calculation gets a number: 1, 2, 3… for each user, in the order started. A number is never used again, not even after a delete. A TS search, or a workflow, is one calculation. Each structure in it gets a code made from that number, in the order made:
- `3-sm1`, `3-sm2`: the starting materials;
- `3-scan1`: the scan;
- `3-complex1`, `3-complex2`: the reaction complex (a second one if it was tried again);
- `3-TS1`, `3-TS2`: the TS and any second attempt;
- `3-product1`: the product;
- `3-irc1`, `3-irc2`: the two IRC sides;
- in a workflow, the step: `5-opt1`, `5-freq1`, `5-uv1`.

**Initials in front.** The code is shown with the initials of the person who ran the calculation: `NM-3-TS1`. The initials come from the profile's *Initials*, if set (as for lab-book codes); otherwise from the first letters of the first and last name; otherwise from the email address. They are stored with the number when the calculation is made, so a later change of name leaves existing codes as they were. Every structure of one calculation keeps the same initials. Calculations made before initials were added got their owner's current initials.

The codes appear in these places:
- the chips in **Your calculations**;
- every structure picker (energy scheme, reaction builder, "a complex I already have") and the 3D viewers;
- the TS, complex and product cards of a search, and the levels of an energy profile (in its CSV);
- the S₁/T₁ minima;
- the names of downloaded files: `NM-3-TS1-input.xyz`, and DFT inputs such as `NM-3-TS1_…-optfreq.inp`;
- the Refine with DFT inputs and zip (`01-ground_NM-3-gs1.inp`, `NM-3-redox-dft-inputs.zip`).

When a re-run reuses a structure, the copy gets the code of its new search. Calculations made before codes existed were numbered in the order they were made.

**Finding a calculation by its code.** Pickers search their labels, so a code typed without the initials (`3-TS1`) still finds it. The API looks a calculation up by either form: `/api/compute-jobs/?code=NM-3-TS1` or `?code=3-TS1`.

## Rotational barriers
The **Rotational barrier** tab estimates how hard it is to turn a bond, which tells you, for example, whether a biaryl will exist as separable atropisomers or whether an amide shows two rotamers in the NMR.
- The studio lists the bonds that can rotate, with biaryl axes and amide C–N bonds first, and draws the structure with atom numbers.
- **Step and direction**, as in Find a TS: steps of 5–30°, and **+ forward**, **− reverse** or **both**. Every sweep starts from the structure as drawn, at its own angle θ₀ (shown as *now*): forward turns θ₀ → θ₀ + 360°, reverse θ₀ → θ₀ − 360°, both does the two (720° in all).
- **MMFF94 estimate** runs that relaxed scan in a few seconds: the chosen dihedral is held at each angle while everything else relaxes.
- **The curve** shows 360° (both sweeps overlaid over the turn from θ₀) or 720° (the reverse sweep left of the start, the forward one right of it). Where the two sweeps differ, the scan shows hysteresis: the relaxed scan followed different conformations. The barrier uses the lower energy found at each angle.
- You get the energy curve, the barrier in kcal/mol and kJ/mol, the transition-state angle and the half-life of rotation at 25 °C (Eyring equation).
- The **barrier** is the lower of the two ways round. A 2,2'-disubstituted biaryl usually racemises through the anti transition state, not the syn one.
- **Atropisomer class** follows LaPlante: class 1 below 20 kcal/mol (interconverts within a minute), class 2 from 20 to 30 kcal/mol (minutes to years: check by chiral HPLC), class 3 above 30 kcal/mol (stable, separable).
- **Under your conditions**: give the reaction temperature and time to see the half-life there and how much ee an enantiopure atropisomer keeps (ee decays as e^(−2kt)). Give the shift difference between the two rotamers' signals (e.g. 0.05 ppm at 400 MHz = 20 Hz) to get the **coalescence temperature** and whether the 25 °C NMR spectrum shows two sets of signals, broad peaks or one averaged set.
- **xtb (GFN2) scan** sends the same scan to the server as a background job when xtb is installed (two jobs at once for *both*), from the studio's 3D geometry with its charge and multiplicity (a radical cation is scanned as one). Use **curve** in the job list to plot it.

Force-field barriers are rough: MMFF94 tends to overestimate hindered biaryls (2,2'-dimethylbiphenyl: about 23 kcal/mol here against about 18 measured) and underestimate amides. The electronic energy stands in for ΔG‡, with no entropy and no solvent. Use the numbers to rank structures and to decide what to calculate properly with xtb or DFT.

## Local xtb and CREST jobs
If the server has the free **xtb** and **CREST** programs from the Grimme group, you can start these jobs from the studio: xtb **single point** (energy, HOMO–LUMO gap), **optimisation**, **optimisation + frequencies** (free energy, zero-point energy, and a check that the structure is a true minimum with no imaginary frequencies), the **relaxed dihedral scan** described above, and the CREST **conformer search**.
- they run in the background worker, up to ten waiting or running per person and 200 atoms per structure;
- results come back as an optimised XYZ, the energy, and for CREST the conformer ensemble, with the log file.

**Administrators**: put the Linux binaries of `xtb` and `crest` in `compute/bin/` next to `docker-compose.yml`. That folder is mounted into the backend and worker containers. Restart the stack. The studio detects the programs automatically.

Without the programs, the studio still shows the exact command lines to run on any machine.


## Workflows (multi-step xtb jobs)
The **xtb workflows** tab chains calculations the way a computational chemist does: each step starts automatically from the previous step's result.
- **Steps**: single point, optimisation, optimisation + frequencies, **frequencies at the given geometry** (no optimisation: the check for a transition state), relaxed dihedral scan, and the CREST conformer search. Up to six steps.
- **Where the next step starts**: the previous step's result (optimised or lowest structure), or its **highest-energy frame**, e.g. the maximum of a scan as a TS guess.
- **Settings for the whole workflow**: method (GFN2-xTB, GFN1-xTB, GFN0-xTB, GFN-FF), implicit solvent (ALPB), charge and multiplicity; per step the convergence level, the scan dihedral and points, the CREST energy window.
- **Templates**: Opt → Freq; Conformers → Opt → Freq; Scan → TS check (frequencies at the scan maximum); Opt → single point with GFN1 as a cross-check.
- If a step fails, the steps that start from it are stopped and marked. Steps that start from an earlier step still run: in the excited-state and redox calculations, a failed triplet or radical ion does not stop the others.

**Results** (click a step):
- energy, HOMO–LUMO gap, free energy, enthalpy, zero-point energy, barrier;
- **frequencies** with imaginary modes in red, and a verdict: a true minimum, one imaginary mode (a transition-state candidate), or a higher-order saddle point;
- every **frame** of a scan (with its dihedral) or every CREST conformer, with its relative energy;
- downloads: all frames as one **multi-XYZ trajectory**, the **optimisation trajectory**, the **normal modes** (`g98.out`, which GaussView, Avogadro and Chemcraft can animate), the input geometry and the output log.

**Any geometry can go further**: from the final structure or any frame, *Use* starts a new workflow from it, downloads it as XYZ, or writes an input to refine it elsewhere: ORCA OptTS (GFN2-xTB or r2SCAN-3c, exact Hessian at the start), ORCA Opt Freq (r2SCAN-3c), Gaussian `opt=(ts,calcfc,noeigentest) freq` and a Gaussian IRC, with the charge, multiplicity and solvent carried over.

A typical TS hunt: scan the bond or dihedral → frequencies at the maximum (one imaginary mode?) → check the mode in GaussView → refine with ORCA OptTS or Gaussian opt=ts → confirm with an IRC.

## Transition states, barriers and mechanisms

### TS optimisation (P-RFO)
xtb has no saddle-point optimiser of its own, so CheMTlab drives it: **partitioned rational-function optimisation** (Baker's eigenvector following) in Cartesian coordinates, with translations and rotations projected out. xtb supplies energies, gradients and an exact Hessian, recalculated every few steps and updated with Bofill's formula in between.
- It maximises along one mode and minimises along all others. It starts on the soft mode that moves the reaction coordinate most (the scanned bond, angle or dihedral, when there is one) and stays on that mode by continuity.
- Convergence uses Gaussian's force thresholds. A final frequency job checks that the structure is a first-order saddle point (exactly one imaginary mode).
- A leftover small imaginary mode (typically a methyl rotor) is nudged away and the optimisation continues. If that does not converge, the TS is kept and the mode is reported.
- From any frame: **Use → Optimise as a transition state**, or as a minimum (opt + freq).

### Barrier study
On a finished scan, click any point of the curve to see it in 3D (the scanned atoms are highlighted) and label it **ground state** or **transition state**. The lowest point and the scan's lower-path TS are labelled for you. **Optimise** then runs opt + freq on each ground state and P-RFO + freq on each TS, one after another. The result shows:
- **ΔE‡, ΔH‡, ΔG‡** between the lowest ground state and the lowest TS, with a check for each structure (true minimum, one imaginary mode);
- a 3D view of every optimised structure;
- the Eyring half-life at the chosen temperature;
- the **GoodVibes correction** (on by default): quasi-harmonic thermochemistry with the same formulas and defaults as GoodVibes (Luchini et al., F1000Research 2020). That means Grimme's quasi-RRHO entropy and Head-Gordon's enthalpy for modes below the cutoff (100 cm⁻¹), at any temperature, with a 1 M or 1 atm standard state. Turn it off to see the plain rigid-rotor harmonic-oscillator values (the half-life follows the ΔG‡ shown). For water and ethane the harmonic values match xtb's own thermochemistry to 0.01 kcal/mol.

### Scans of bonds and angles
A scan can follow a **bond** (2 atoms, from/to in Å), an **angle** (3 atoms) or a **dihedral** (4 atoms). Pick the atoms by clicking them in the 3D picker. A bond scan from the separated to the bonded distance is the quickest TS guess for an addition, a radical attack, a cyclisation or a migration. It reports the barrier from the start, the energy at the end, and the highest point as the TS guess. The template **Bond scan → TS → Freq** does it in one go.

### Radicals and open-shell species
Set the multiplicity (2 for a radical, 3 for a triplet) and switch on **Open shell: spin-polarised**, which uses spin-polarised xTB (tblite).

### Reactivity
- **Fukui indices** (condensed): f⁰ for radical attack, f⁺ for nucleophilic attack, f⁻ for electrophilic attack. The most reactive atoms are listed and coloured in 3D.
- **Vertical IP / EA** with the derived electronegativity, hardness and electrophilicity index.

### Photocatalysis
The **Photocatalysis** tab optimises the ground state, the radical cation, the radical anion and the lowest triplet (spin-polarised, with frequencies, in implicit solvent). For a radical catalyst (odd number of electrons) the two ions are closed-shell and the triplet becomes the quartet. A charge and multiplicity that cannot fit the structure are refused. From the quasi-harmonic free energies it gives:
- E(PC•+/PC) and E(PC/PC•−), in V vs SCE;
- the adiabatic triplet energy E_T;
- the excited-state potentials E(PC•+/PC*) = E_ox − E_T and E(PC*/PC•−) = E_red + E_T, on a redox ladder.

xtb with ALPB is good for comparing catalysts and substrates at the same level; expect errors of a few tenths of a volt in absolute values.

### Mechanism builder
At the bottom of the studio, build a **free-energy profile**:
- **Species:** each one is an intermediate or a TS, made of finished calculations with coefficients (e.g. catalyst + substrate, or intermediate + released product), so every point has the same atoms.
- **Profile:** CheMTlab draws it with quasi-harmonic ΔG (or ΔH).
- **Energetic span** (Kozuch–Shaik): it marks the TOF-determining intermediate and TS, and estimates the TOF. For a catalytic cycle, the last species is the first one after one turnover, and ΔG_r enters the span.

## Normal modes in the browser
Every frequency job shows its modes as buttons; click one and the structure vibrates in 3D, with displacement arrows and an adjustable amplitude. Imaginary modes are red, and a transition state opens on its imaginary mode, so you can check at once that it moves the atoms along the reaction coordinate. Optimised structures in a barrier study open the same way.

## Find a property
The **Find a property** tab is one list: open the property you need. Each row says what it gives and how long it takes. Instant ones come from the structure; the others start calculations that keep running, and are kept in **Your calculations**, when you move on.
- **Drug-likeness and descriptors** (instant, RDKit): Crippen logP and molar refractivity, TPSA, H-bond donors and acceptors, rotatable bonds, Fsp³, QED, Lipinski's rule of five, Veber's rules, aqueous solubility (ESOL, log S and mg/mL) and the synthetic accessibility score. Each with its paper.
- **Sterics** (instant, on the 3D model): click the atom a substituent hangs on (or the H it replaces) and its first atom for **Sterimol L, B1, B5**; click a centre (a metal, a catalyst's reactive atom) for the **percent buried volume** in a 3.5 Å sphere (radius and hydrogens adjustable); the solvent-accessible surface and van der Waals volume always. Bondi radii: tert-butyl comes out L 4.17, B1 2.86, B5 3.27 Å (Verloop's CPK table 4.11, 2.59, 2.97); %Vbur uses Bondi × 1.17 as SambVca. One conformer: optimise first, or use a calculation's geometry.
- **logP from physics** (1–2 min): the molecule optimised in water and in octanol (GFN2-xTB, ALPB); logP = ΔG(water → octanol) / (−RT ln 10). Checked here: toluene 2.65 (experiment 2.73), aspirin 1.12 (1.19), ethanol 0.32 (−0.31). Expect about one log unit of error, more for zwitterions; for an ion it is the ion's own partition, not log D.
- **pKa** (a few minutes): the acidic protons and basic atoms are found for you (carboxylic acids, phenols, thiols, alcohols, ammonium and pyridinium ions; primary, secondary and tertiary amines, anilines, pyridine-type N). Pick one: the molecule and its other protonation state are compared with a reference of the same kind and known pKa (HA + Ref⁻ → A⁻ + HRef), all optimised with frequencies in water. Checked here: benzoic acid 4.4 (4.2), p-cresol 10.9 (10.3), 3-picoline pKaH 6.3 (5.7), ethylamine pKaH 11.0 (10.7). GFN2-xTB fails for some charged forms (formic acid −1.7 vs 3.75; nitrophenols and nitroanilines several units off): nitro compounds and results far from the reference are flagged **unreliable**; use DFT for those.
- **pKa of C–H acids** (approximate, about 10 minutes): acidic C–H next to a ketone, a nitro group or a sulfone, between two carbonyls, benzylic and cyclopentadiene C–H appear as separate (purple) sites. They are on **Bordwell's DMSO scale**, where most carbon acids were measured, not in water. The same exchange with a reference of the class (acetone 26.5, nitromethane 17.2, dimethyl sulfone 31.1, diethyl malonate 16.4, fluorene 22.6), but every species in DMSO (ALPB) and after a **conformer search** (RDKit + xtb, ten candidates; the carbanion's shape matters most), then optimised with frequencies. Each result carries its class's typical error. Run through the app end to end: acetophenone 24.3 (experiment 24.7).
- **Bond dissociation energies:** click two bonded atoms to add a bond (up to six). Each bond is cut homolytically. The parent and both radicals (spin-polarised doublets) are optimised with frequencies. A charged or radical parent keeps its charge and unpaired electrons, and each fragment gets its share; identical fragments are computed once, and single atoms such as H• and Cl• get a single point plus 5/2 RT. You get BDE as ΔH₂₉₈, ΔG₂₉₈ and ΔE, with the weakest bond highlighted. For HAT selectivity, pick every C–H bond of a substrate.
- **Redox potentials:** the photocatalyst profile. It gives E(ox), E(red), the triplet energy and the excited-state potentials vs SCE, on a redox ladder. GFN2-xTB only: plain GFN2 energies of the radical ions put ionisation potentials and electron affinities about 4.8 eV too high, so both potentials get xtb's own IP/EA shift (4.8455 eV, the one `xtb --vipea` uses) before referencing to SCE. Naphthalene E(ox) comes out +1.5 V vs SCE (experiment +1.6). GFN1-xTB has no published shift, so it is no longer offered; older GFN1 runs show only the triplet energy.
- **Excited states:**
  - They start from a closed-shell (singlet) ground state: for a radical or a triplet the button is off, and the redox potentials are the place to go.
  - S₀ and T₁ are optimised with frequencies, giving the adiabatic triplet energy and E₀₋₀.
  - Cross single points give the vertical S₀→T₁ gap and the **phosphorescence** estimate (vertical T₁→S₀ at the T₁ geometry).
  - With **sTDA-xTB** installed (`stda` and `xtb4stda` on the server, Linux), you also get the **UV-Vis spectrum** (excitations broadened into a spectrum, λmax) and a **fluorescence** estimate. The fluorescence uses the S₁ energy at the T₁ geometry as a stand-in for the relaxed S₁.
  - With **OMNI-P3x** installed (see below), the ten lowest singlets again from a machine-learning potential at TDA-ωB97X-D/def2-SVP quality, in seconds, next to the sTDA-xTB ones, with the spread of its four networks (an "uncertain" badge when they disagree).
  - With **excited-state g-xTB** installed (see below), you also get **S₁, T₁ and ΔE_ST** by ΔSCF: the screen for OLED emitters. A small gap (below 0.2 eV) marks a TADF candidate; a negative one an inverted-gap (INVEST) emitter, which sTDA cannot describe.

### How good is the C–H pKa? (benchmark)
19 carbon acids against Bordwell's DMSO values, run with the recipe above (GFN2-xTB/ALPB(DMSO), six conformers per species, opt + frequencies, G at 298 K):

| Class (reference) | Checked: calculated (experiment) | Mean error |
|---|---|---|
| Ketone α-C–H (acetone 26.5) | acetophenone 24.8 (24.7), cyclohexanone 26.1 (26.4), 3-pentanone 25.6 (27.1) | 0.7 |
| Nitroalkane (nitromethane 17.2) | nitroethane 15.4 (16.7), 2-nitropropane 16.5 (16.9), phenylnitromethane 10.3 (12.2) | 1.2 |
| Sulfone α-C–H (dimethyl sulfone 31.1) | methyl phenyl sulfone 30.4 (29.0) | 1.4 (one compound) |
| 1,3-Dicarbonyl (diethyl malonate 16.4) | dimethyl malonate 14.3 (15.9), acetylacetone 16.1 (13.3), ethyl acetoacetate 15.8 (14.2), Meldrum's acid 7.8 (7.3) | 1.6 (max 2.8) |
| Benzylic, cyclopentadienyl (fluorene 22.6) | 9-phenylfluorene 17.6 (17.9), indene 21.3 (20.1), cyclopentadiene 21.0 (18.0), diphenylmethane 30.4 (32.2), triphenylmethane 25.9 (30.6), toluene 41.4 (43) | 2.1 (max 4.7) |
| Nitrile α-C–H | phenylacetonitrile and malononitrile 3–7 units off whichever nitrile is the reference | **not offered** |

- One reference for every class does not work: acetone alone gives a mean error of 5.3 and up to 15 units (nitro compounds, dicarbonyls). The class reference is what makes this usable.
- The references for dicarbonyls (diethyl malonate) and hydrocarbons (fluorene) were chosen after seeing these numbers, so their errors are in-sample and likely optimistic; the ketone, nitro and sulfone references are the parent compounds, chosen beforehand.
- Nitrile-stabilised carbanions are misplaced by GFN2-xTB, so those sites are shown but switched off, with the reason. Esters, amides and aldehydes were not benchmarked and are not offered.
- Errors grow for highly delocalised anions (triphenylmethane −4.7, cyclopentadiene +3.0) and far from the reference: results more than 10 units from it are flagged unreliable. For a decision, refine with DFT.

## Concerted scans (cycloadditions)
A bond scan can drive a **second bond at the same time** (`atoms2`): both distances change together, as in a Diels–Alder or other concerted cycloaddition. The robust way is the retro scan: start from the optimised product and stretch both new σ-bonds from about 1.55 to 3.3 Å.

## Know the method: where GFN2-xTB is good and where it is not
- **Good:** geometries, conformers, frequencies for thermochemistry, trends within a series, quick TS searches whose structures you then refine.
- **Biased:** reaction energies that trade π-bonds for σ-bonds.
  - **Cycloadditions:** CheMTlab's own test gives GFN2 a cyclohexene → butadiene + ethylene energy of +67 kcal/mol (GFN1 +65), against about +45 kcal/mol at high level. So Diels–Alder reactions come out about 20 kcal/mol too exothermic, and the retro barrier too high.
  - **SN2:** gas-phase barriers come out low.
- **Rule:** use xTB to find and characterise the stationary points (minima, one-imaginary-mode TSs, the reaction path). Then take the geometries to DFT for the energies, with the ORCA or Gaussian inputs from any geometry.

## Automatic verification of minima and transition states
Every **opt + freq** must end with no imaginary frequency and every **TS optimisation** with exactly one.
- If not, CheMTlab displaces the structure along the offending normal mode(s), in both directions, and re-optimises: opt + freq for a minimum, P-RFO + freq for a TS. It keeps the lowest structure that passes.
- This continues for up to 10 minutes per job.
- Every attempt is listed on the job, and the job says **Verified** or explains what is left. A TS search that ends with no imaginary mode is reported as having fallen into a minimum.

## Orbitals and densities
Any finished calculation can show, as isosurfaces in 3D:
- HOMO−1, HOMO, LUMO and LUMO+1, with the frontier-orbital energies and the gap;
- the valence density and, for open-shell species, the **spin density**;
- the **FOD** (fractional occupation density, with N_FOD), which flags diradical or multireference character.

A quick xtb single point on the geometry writes the orbitals, and CheMTlab evaluates them on a grid; the orbitals and densities integrate exactly (e.g. 8.00 valence electrons for water, spin 1.00 for the methyl radical). Use the isovalue slider to adjust the surfaces.

## Reaction profiles for A + B
**Calculations → Reaction profile (A + B)**:
1. Enter two reactants (or pick a preset: SN2, Diels–Alder, radical addition, HAT). Click the atom of A and the atom of B that bond.
2. B is placed to face A along A's outward direction (a backside attack for SN2 comes out at 180°), at the chosen distance. Rotate it about the approach axis with the slider.
3. For a concerted cycloaddition, switch on the second bond and pick a second pair. B is then stacked face to face over A's π-face, with both forming bonds parallel and equally long.
4. **Run reaction profile**:
   - A and B are optimised with frequencies;
   - the forming bond(s) are scanned from the reactant complex;
   - when the scan is done, the reactant complex, the TS (P-RFO) and the product complex are optimised and verified automatically;
   - the profile **A + B → RC → TS → PC** is drawn and saved in the mechanism builder.

**Only optimise this complex** builds just the reactant complex.

## Calculations without a structure
The **Calculations** section at the bottom of the studio is always there. It lists every calculation you have run, with its results, frames, modes and orbitals. Any geometry from it can start a new workflow without entering a molecule first.

## Two-reactant studies (A + B)
**Calculations → Two reactants (A + B)** is the planner for bimolecular chemistry.

1. **Reactants:** type a SMILES, **draw** in the editor, or take an optimised geometry **from a past calculation**, for A and for B, with charge and multiplicity (open-shell species run spin-polarised). Presets cover SN2, Diels–Alder (butadiene + acrolein), Michael addition, radical (Giese) addition, HAT (t-BuO• + THF) and an aldol.
2. **What to compute** (tick what you need, then **Run selected**):
   - *For each reactant:* conformer search (CREST), verified opt + freq, reactivity descriptors (vertical IP/EA and Fukui indices), excited states (E_T, phosphorescence, UV-Vis and fluorescence with sTDA-xTB), redox potentials.
   - *For the pair:* the FMO / conceptual-DFT analysis, the reactant complex, the full reaction profile.
3. **Reactivity analysis**, from the descriptors:
   - μ, η and ω for each reactant;
   - the direction and size of electron flow (ΔN), which partner is the electrophile, and Δω (polar vs non-polar reaction);
   - the dominant frontier interaction (IP(A)−EA(B) vs IP(B)−EA(A)), i.e. normal vs inverse electron demand;
   - **the suggested bonding atoms**: the largest f⁻ on the nucleophile meeting the largest f⁺ on the electrophile, f⁰ for radicals, and the top two sites for concerted cycloadditions. **Use the suggested atoms** places B accordingly.
4. **Reacting atoms and the reactant complex:** adjust by clicking, set the distance and rotation, and run the reaction profile.

Jobs wait in a queue and run two at a time on the server (`CHEMTLAB_MAX_PARALLEL_JOBS`), so a large plan does not overload it. Each user can have up to ten waiting or running.

## UV-Vis with sTDA-xTB
With `stda` and `xtb4stda` installed (official Linux binaries from github.com/grimme-lab/xtb4stda; set `CHEMTLAB_STDA` and `CHEMTLAB_XTB4STDA`, and `XTB4STDAHOME` to the folder with the `.param_stda*` files), UV-Vis is available as a workflow step and in the excited-state calculation. On a Windows workstation the Linux binaries run through WSL via two small `.cmd` launchers. Benzene's lowest excited state comes out at 5.00 eV / 248 nm (experiment about 4.9 eV / 254 nm).

**Excited-state g-xTB (S₁–T₁ gaps).** The Grimme group's `xtb_ST-gxtb` (github.com/grimme-lab/SI-OLEDgxtb; preprint doi 10.26434/chemrxiv.15013339) computes S₁ and T₁ as separate maximum-overlap SCF solutions (ΔSCF). It is licensed **CC BY-NC-SA 4.0 (non-commercial)**, so CheMTlab does not ship it: unpack `release-xtb_ST-gxtb.tar.xz` from that repository on the server and set `CHEMTLAB_GXTB_ST` to the binary and `CHEMTLAB_GXTB_PARAM` to `gxtb-030926-release.toml` (on Windows, a `.cmd` launcher into WSL as for sTDA, with the WSL path of the parameter file). The excited-state calculation then adds one step at the S₀ geometry:
- S₀, spin-polarised; its wavefunction starts every excited state;
- S₁ (open-shell singlet) and T₁ from HOMO→LUMO, HOMO−1→LUMO, HOMO→LUMO+1 and HOMO−1→LUMO+1;
- each state is the lowest solution that converged and did not fall back to S₀ (all eight are listed);
- with a solvent, CPCM with that solvent's dielectric constant.
Results are vertical (at the GFN2-xTB geometry) and S₁ is not spin-purified (⟨S²⟩ ≈ 1), as in the paper's screening protocol.

## OMNI-P3x: a machine-learning potential for ground and excited states
OMNI-P3x (Dral group, MLatom 3.28; arXiv 2611.32133) is an ensemble of four neural networks for the ground state and the singlet excited states of neutral and charged closed-shell organic molecules (H, B, C, N, O, F, Si, P, S, Cl, Br, I). It gives S₀ energies and geometries at ωB97M-D3(BJ)/def2-TZVPP quality and vertical singlets with oscillator strengths at TDA-ωB97X-D/def2-SVP quality, in seconds on a CPU. Checks: acetone S₁ (n→π*) 4.29 eV (experiment about 4.4); p-benzoquinone S₁ 2.76 eV (about 2.5), bright π→π* 5.67 eV (about 5.1). No triplets and no radicals: an odd-electron molecule is refused.
- **Where:** the excited-state calculation adds it at the S₀ geometry; in **Workflows**, the step "OMNI-P3x machine-learning potential" and the template "OMNI-P3x: Opt → singlets" optimise S₀ and give ten singlets. It is also a **method** like the xtb levels: choose it for an optimisation or a single point (Workflows, Method), and the optimised structure appears in the result, the 3D viewer and every geometry picker (stretched water relaxes to O–H 0.962 Å in 8 steps). For frequencies, follow with a GFN2-xTB step ("Method for this step").
- **Install** (MLatom is MIT-licensed, Linux only): a Python 3.12 environment with the CPU build of PyTorch and `pip install mlatom>=3.28.1` (about 1.9 GB; the 67 MB of weights download on first use into `~/.mlatom/models`). Point `CHEMTLAB_MLP` at that Python. On Windows, a `.cmd` launcher into WSL, as for CREST: `scripts/dev-backend.ps1` picks up `%USERPROFILE%\tools\mlp\python.cmd`. Install the CPU PyTorch before MLatom, or pip pulls the 3.5 GB CUDA build.

## Methods: choosing one, and adding a new one
Every calculation that runs at a level of theory has a **Method** choice in Workflows, for the whole workflow and, if needed, for each step ("Method for this step": optimise with OMNI-P3x, then frequencies with GFN2-xTB). The **Methods** tab lists them all with what they can run and what to cite:
- **GFN2, GFN1, GFN0-xTB and GFN-FF** (xtb): everything, from single points to TS searches.
- **g-xTB** (when installed, see above) and **OMNI-P3x** (when installed): single points and optimisations. A step they cannot run is marked in red and the workflow does not start until it uses another method.
- **Methods an administrator added:** what their capabilities say.

**Adding a method** (for example a new tight-binding level the day it comes out) needs no code change. An administrator (a superuser) opens **Methods → Add a method**, or the Django admin, and gives:
- **Name** (as shown in the pickers) and a short **key**.
- **Program:** the full path of the executable, or a `.cmd` (Windows) or `.sh` launcher, e.g. one that runs a Linux program through WSL, as for CREST.
- **Arguments**, with placeholders: `{xyz}` (the input geometry, written as `molecule.xyz` in the job folder), `{charge}`, `{uhf}` (unpaired electrons), `{mult}`, `{nprocs}`, `{opt}` and `{solvent}`. `{opt}` becomes the "when optimising" text (e.g. `--opt`) for an optimisation and nothing for a single point; `{solvent}` becomes the solvent text with `{name}` filled in (e.g. `--alpb {name}`), or nothing in the gas phase. Example for a new xtb-like program: `{xyz} --gfn3 --chrg {charge} --uhf {uhf} {opt} {solvent}`.
- **Output format:** *xtb style* (the optimised geometry in `xtbopt.xyz`, the energy from "TOTAL ENERGY … Eh" or the geometry's comment line); *XYZ / extended XYZ* (`output.xyz`, or the file named, with `energy=…` in Hartree on the comment line, as ASE writes it; for a multi-frame file the last frame counts); *ORCA style* ("FINAL SINGLE POINT ENERGY", geometry in the file named). The **geometry file** box overrides the format's default name.
- **Capabilities:** single points, optimisations, implicit solvent. These decide where it is offered.
- **Paper to cite** and its DOI link: shown under the workflow and in the Methods tab.

Saving runs it on **water**: a single point, and an optimisation if ticked. The method is offered only when the energy is read back, the atom count matches and both optimised O–H bonds lie between 0.85 and 1.15 Å. Otherwise the tab shows the program's output to fix the entry, and **Test on water** runs the check again. Changing how it runs (program, arguments, format, capabilities) tests it again. Calculations then run it in place of xtb and keep the method's name and paper in their results.

This was checked end to end by registering xtb's GFN-FF as if it were a new program (`{xyz} --gfnff --chrg {charge} --uhf {uhf} {opt} {solvent}`, xtb style): it passed the water test and optimised a stretched ethanol (C–O 1.62 Å back to a normal bond) without going through the built-in xtb path (`test_methods.py`). Frequencies, scans and TS searches still need one of xtb's own levels: an added method gives energies and optimised geometries.

## S₁ and T₁ minima (excited-state optimisations)
Is there a way to take a molecule and optimise its S₁ state directly? Yes, three ways, all running the same calculations:
- **From a conformer or any finished calculation:** in **Your calculations**, open it, then **Use → Optimise S₁ and T₁ minima**. For a conformer search, each conformer row has the same Use menu.
- **In Find conformations:** the **S₁ and T₁ minima** card below the workflow builder starts from the geometry shown there. That is the chosen starting geometry ("Start a new workflow from here"), else the locked 3D geometry, else the drawn structure.
- **In Find a property → Excited states**, under the excited-state calculation.
- **As one step of a workflow:** an optimisation, a single point or an opt + freq step has an **Electronic state** choice: ground state, S₁ or T₁. This gives the geometry; for adiabatic energies use the card, which runs S₀ at the same level.

**What it runs.** With excited-state g-xTB installed (xtb_ST-gxtb; Bädorf et al., ChemRxiv 2026, see the OMNI-P3x and g-xTB notes above for licence and set-up), three optimisations, all at that one level:
1. S₀, spin-polarised.
2. S₁ from the S₀ minimum. S₁ is the HOMO→LUMO open-shell singlet, found by ΔSCF with maximum overlap. Every optimisation step starts again from the S₀ orbitals of the same geometry.
3. T₁ from the S₀ minimum, the spin-polarised triplet.

At each excited minimum S₀ is computed again. That gives the vertical emission (fluorescence from S₁, phosphorescence from T₁), and it checks that S₁ has not fallen back to S₀: if S₁ comes within 0.05 eV of S₀, the calculation stops and says so.

**What you get.** The three structures in 3D, their energies, the adiabatic S₀→S₁ and S₀→T₁ energies, the emission from each minimum and the adiabatic S₁–T₁ gap (negative means inverted, S₁ below T₁).

These are electronic energies at each state's own minimum, with no zero-point energy. An optimisation keeps the symmetry it starts with: start from a real conformer, not a flat drawing.

**Without excited-state g-xTB**, S₁ cannot be optimised: the card says what is missing, which is the xtb_ST-gxtb binary and its parameter file (CC BY-NC-SA, installed by an administrator, never shipped with CheMTlab). T₁ and S₀ then run with GFN2-xTB, with T₁ as the triplet ground state.

**Check (formaldehyde, n→π\*, real run in `test_refine.py`):**

| | This calculation | Experiment |
|---|---|---|
| C=O in S₀ | 1.20 Å | 1.21 Å |
| C=O in S₁ | 1.32 Å | 1.32 Å |
| C=O in T₁ | 1.30 Å | – |
| S₀→S₁, adiabatic | 3.66 eV | 3.49 eV (0–0) |
| S₀→T₁, adiabatic | 3.39 eV | 3.12 eV (0–0) |
| S₁–T₁ gap | 0.27 eV | about 0.37 eV |

The run started planar, so both excited minima stayed planar; the real ones are slightly pyramidal. **Benzaldehyde**, run through the app from its locked 3D geometry, took under a minute: S₀→S₁ 3.35 eV (experiment 0–0: 3.34 eV), S₀→T₁ 3.16 eV (3.12 eV), S₁–T₁ gap 0.19 eV, emission 2.90 eV from S₁ and 2.79 eV from T₁. The experimental values are 0–0 energies, which include zero-point energy, so a few tenths of an eV of difference is expected. Refine with TD-DFT (next section).

## Refine with DFT (every property)
Every computed property has a **Refine with DFT** panel under its result:
- redox potentials and triplet energy
- bond dissociation energies
- pKa, including C–H pKa
- triplet energies and S₁/T₁ minima
- barriers from a scan study
- energy profiles, including those the TS finder builds

The panel does three things:
1. **Inputs.** Choose ORCA or Gaussian, the functional, the basis set and the cores and memory. You get one input per species the property needs, each with the job it needs:

   | Species | DFT job |
   |---|---|
   | Minima | Opt + Freq |
   | Transition states | OptTS + Freq |
   | S₁ | TD-DFT optimisation of root 1 |
   | S₀ and T₁ of the S₁/T₁ card | Opt |
   | Single atoms | Single point |

   Charge, multiplicity, solvent (CPCM in ORCA, SMD in Gaussian, same as the original unless you change it) and the starting geometry come from the original calculation. Each input is named after its species (`02-cation.inp`). **All inputs (.zip)** adds `run_all.sh` (run them one after another), `submit_slurm.sh` (one SLURM job each, with the cores and memory chosen; adapt the partition and module) and a README listing the outputs needed.
2. **Outputs.** Drop all the ORCA `.out` or Gaussian `.log` files at once. Each is matched to its species:
   - by its file name, when it starts with the input's name;
   - otherwise by charge, multiplicity, the same atoms in the same order, and the geometry (best-fit RMSD to the original structure);
   - where those cannot decide, by the frequencies: one imaginary frequency means the transition state, a TD-DFT optimisation means S₁.

   Each file shows what it was matched to, and warns when it is not a minimum, is a TS without exactly one imaginary frequency, ended abnormally, or moved far from the original geometry. A file that fits no species is reported and not used. You can add a single point at a higher level (DLPNO-CCSD(T), a double hybrid) next to its Opt + Freq output: its electronic energy is used, with the thermal correction from the frequencies.
3. **Comparison.** The property is recomputed with the same formula from the DFT energies and shown next to the original method's value, with the difference and a small bar chart for each value.
   - **Which energy.** The comparison uses the Studio's energy choice, the same selector and setting as the energy profiles:
     - ΔE (electronic), ΔE + ZPE, ΔH or ΔG;
     - for ΔH and ΔG, the GoodVibes quasi-harmonic correction on or off (Grimme qRRHO entropy, Head-Gordon enthalpy, 100 cm⁻¹ cutoff).

     The choice applies to both levels, so the comparison is like for like: a redox potential, BDE, pKa, barrier or profile level from ΔG at xtb is compared with the same from ΔG at DFT. Each value's label says which energy it comes from. **Show the energies used** lists, for every species, the energy (Eh) behind the numbers at each level. The chart and the CSV/image export follow the choice. BDEs keep their own choice, ΔH by default as BDEs are usually quoted; every other property shares the Studio-wide choice.
   - **DFT energies (.csv).** Every energy read from the DFT outputs, one row per species, in absolute Eh, with the original method's values in the same row:
     - code, species, the file it came from, program, method and basis set (from the route);
     - charge and multiplicity;
     - E, the ZPE correction, H and G (each quasi-harmonic and RRHO), and the number of imaginary frequencies.

     This is in addition to the comparison CSV (the property values), and is the same whatever energy the comparison uses. The energy profile's Refine panel offers it too.
   - **Without frequencies.** ΔE + ZPE, ΔH and ΔG need frequencies for every species, at that level. Where some are missing they are greyed out, with the species named. Examples: the S₁/T₁ minima (optimisations without frequencies), a TD-DFT optimisation of S₁, or an output from an Opt without Freq. ΔE is always available.
   - H, G and the ZPE at both levels come from CheMTlab's own thermochemistry (as for xtb) at the same temperature, cutoff and standard state. Only the electronic structure differs. On the ORCA test file, this G agrees with ORCA's own to within 0.5 kcal/mol.
   - One method-specific term differs: xtb redox potentials include GFN2-xTB's IP/EA shift, and DFT potentials do not (ΔG − 4.68 V vs SCE).

**One mechanism for every property (for developers).** `backend/apps/chemistry/refine.py`: a property is a *recipe*, made of three parts:
- the **species** it needs, each with charge, multiplicity, solvent, the calculation it came from and the DFT job it needs;
- a **formula**: a function of each species' chosen energy (Eh; ΔE, ΔE + ZPE, ΔH or ΔG, harmonic or quasi-harmonic, picked by `refine.pick` from the query's `energy` and `qh`) that returns the values. The formula never sees which energy it got, so every property follows the choice;
- a flag in the formula's context for terms that apply only to the original method.

`recipe_for` recognises a calculation by the roles of its jobs. Energy profiles are read from their Mechanism, so profiles from the TS finder need no change of their own. A new property gets inputs, matching, parsing and the comparison by adding one recipe. Outputs are read by `dftout.py`:
- **ORCA:** the last FINAL SINGLE POINT ENERGY, frequencies, last geometry, charge and multiplicity from the input echo, solvent.
- **Gaussian:** the last SCF Done (EUMP2 for double hybrids, the TD-DFT total energy for an excited-state optimisation), frequencies, last orientation, the route section.

The tests use trimmed ORCA 6 and Gaussian 16 outputs, which keep the lines CheMTlab reads in each program's own layout (`tests/data/dft`). They check every energy choice at both levels against `thermo.thermo` on those outputs, and the cases without frequencies.

## View outputs (nothing saved)

The **View outputs** tab, just before Methods, shows what is in a calculation's files. Drop them on the box, or click it to choose them from your computer. Several files can be open at once.

**Nothing is stored.** Cube and .xyz files are read in your browser and never sent. The other files are sent one at a time to `/api/chem/view-outputs/`, which:
- holds each upload in memory only (no temporary file, whatever its size; up to 80 MB a request);
- parses it (`outview.py`) and returns the result;
- writes no database row and no media file.

| File | What is shown |
|---|---|
| ORCA output (.out, .log) | everything in the list below |
| Gaussian output (.log, .out) | everything in the list below; ⟨S²⟩ before annihilation |
| ORCA .hess | geometry, frequencies, animated normal modes |
| ORCA .engrad | energy, geometry, largest and RMS gradient |
| Gaussian .fchk | method, basis, charge, multiplicity, energy, dipole, frontier orbitals, Mulliken charges |
| xtb output | method, charge, multiplicity, solvent, energy, convergence, HOMO/LUMO/gap, dipole, charges, frequencies, ZPE/H/G |
| xtbopt.log, any multi-structure .xyz | every frame with its energy, played back |
| .molden | geometry, frequencies with modes and IR intensities, frontier orbitals |
| Cube (.cube, .cub) | isosurfaces on the molecule, isovalue slider, ± lobes (blue +, red −), grid summary |

For ORCA and Gaussian outputs, where the file has them:
- **Parameters table:** program and version, method, basis set, keywords, charge, multiplicity, solvent, final energy, SCF and optimisation convergence, dipole, HOMO, LUMO and gap, ⟨S²⟩.
- **With frequencies:** number of imaginary frequencies, lowest frequency, ZPE/H/G as the program printed them, and CheMTlab's quasi-harmonic G (298.15 K, 1 M, from `thermo.thermo`, as Refine with DFT computes it).
- **Optimisation:** the energy of every step (kcal/mol relative to the last). Click a point, or use the slider, to see that step's geometry. The steps download as a trajectory .xyz.
- **Frequencies:** click one to animate the mode; the full-page view lists every mode. An IR spectrum (Lorentzian bands, adjustable width) with the computed sticks.
- **TD-DFT:**
  - a UV-Vis spectrum (Gaussian bands, σ in eV) with the oscillator strengths;
  - an ECD spectrum when the file has rotatory strengths;
  - a table of the states with their main transitions (weights ≥ 0.05; for Gaussian's restricted runs, 2c²).
- **NMR:** absolute isotropic shieldings and anisotropies (δ = σ(reference) − σ at the same level).
- **Charges:** Mulliken, Löwdin, Hirshfeld and CM5, side by side per atom.

**Several files:**
- **One at a time** (click a file's name to show it);
- **Side by side** (two columns);
- **Compare table**: one column per file, every quantity once, plus ΔE to the lowest final energy when every file with an energy has the same atoms and method.

Every table has a **CSV** button. Every plot has **Export**: its data as CSV, a PNG, or an SVG. Geometries download as .xyz. The 3D views export as in the rest of the Studio (PNG, ChimeraX, and the cube itself).

Tests: `test_outview.py` and `outview.test.ts` read trimmed ORCA 6.1, Gaussian 16, xtb 6.7, .hess, .engrad, .fchk, .molden, trajectory and cube files (`tests/data/outputs`). The endpoint test checks that no row, media file or temporary file is left behind.

## Find a TS (step by step)
**Calculations → Find a TS** finds a transition state in four touch-friendly steps:
1. **What do you have?** Two reactants (draw, type, pick from your calculations or import as XYZ), one molecule (intramolecular), a reaction complex you already have, or a TS guess.
   - **Import XYZ** (each reactant, the complex and the TS guess): paste the coordinates or open a `.xyz` file. With or without the atom-count and title lines; element symbols or atomic numbers. The geometry is used as it is, with no new 3D build, so a conformer, a complex or a guess from elsewhere keeps its shape. The title line names it; the multiplicity starts as singlet or doublet from the electron count (change it if needed).
2. **How to look for it?** Bonds that form or break (one or several, concerted), rotate around a bond (a dihedral), or optimise the guess directly.
3. **Tap the atoms** in 3D, two per bond, up to four bonds. CheMTlab works out whether each bond forms or breaks and proposes its end distance (editable per bond); for two reactants, sliders set their distance and orientation. **Move a molecule by hand** shifts or turns one molecule at a time: every separate molecule is its own piece, also when one partner (or the computed complex you start from) holds several, such as an ion pair, a complex or a solvent molecule. Structures typed as several molecules (`C=C.[CH3]`) are built side by side, 3 Å apart, not on top of each other.
4. **Find it.** One button runs the whole chain, each step starting by itself:
   - the separated reactants (for the profile);
   - a relaxed scan, the backbone of the search;
   - **its two ends optimised** (with frequencies): the start as the reaction complex, the end (the lowest point past the bond, never a squeezed one) as the product complex. A complex that falls into the bond while optimising is optimised once more with the other molecule moved 1 Å further away along the forming bonds, where a loose complex can be a minimum of its own; if it falls in again, it is optimised with the picked bonds held at their start distance (*held apart*). A held complex is not a minimum: nothing keeps the molecules apart at this level, so read the barrier from the separated reactants. A neutral product complex of two or more molecules is also split, and each molecule optimised on its own (radicals as doublets);
   - P-RFO from the best scan point (or the one you pick), verified to have exactly one imaginary mode, and a check that this mode moves the forming or breaking bond(s);
   - an **IRC check**: the TS displaced along the imaginary mode both ways and optimised. It only confirms what the scan gave: when both directions reach the scan's complex and product a short ✓ is shown; only when they reach something clearly different (for example both sides fall to the product) is a warning shown, with the two IRC structures. The TS is kept either way;
   - the energy profile: reactants → reaction complex → TS → product complex → separate products.

**Atoms the imaginary mode should move** (optional, any kind of TS): on *Tap the atoms* (or *Mode atoms* in Edit and re-run), switch on *Pick* and tap atoms in 3D (violet), e.g. the migrating H and its two partners, or the two rings of a biaryl. The TS optimiser starts on the soft Hessian mode that moves them most (together with the scanned bond or dihedral) and follows it from step to step, so it does not slide onto a methyl rotor or another reaction. Every attempt of the search uses them: the first try, the next candidate points, the spare and the rescues. Each exact-Hessian step logs the share of the mode on those atoms (`focus_share`).

**Frequencies in 3D:** a vibrating structure shows its frequency on the view (red for an imaginary mode, with IR intensity in full page). The full-page button of a vibration opens a large view with every frequency to pick from; from there the molecule stage is one click away.

**Rotation around a bond** (atropisomers, amides, biaryls) is a rotational barrier, not a reaction: nothing forms or breaks, so there is no reaction complex, product or IRC. On *Tap the atoms*, after the four dihedral atoms (the current angle is shown), choose the **step** (5°, 10°, 15° or 30°) and the **direction**. Every sweep starts from the structure as drawn, at its own angle: *+ forward* turns it a full circle in + steps, *− reverse* in − steps, and *both* runs the two at the same time from that same structure (+360° and −360°, 720° in all). Nothing is optimised by itself: the scan is the result, and you pick the ground states and transition states on it (below). The curve shows **360°** (both sweeps overlaid over the turn from the start angle) or **720°** (the backward sweep to the left of the start, the forward one to the right; a single sweep is shown with its repeat). Where the two sweeps differ the relaxed scan followed different conformations (**hysteresis**): its size is given; pick your points on the lower curve. Under the picker, a rough estimate from the scan alone (barrier, half-life, atropisomer class, NMR coalescence) is kept for orientation: scan points are not optimised structures.

**Ground states and transition states** (rotation): a rotation often has several minima (rotamers) and several tops, and you choose them. Under the curve, *pick them on the curve* shows the scan (the forward or the backward sweep): click points and label them *Ground state* or *Transition state* (up to 8), then *Optimise*. As in the rotational-barrier tool, ground states get opt + freq and transition states P-RFO + freq along the dihedral, each checked (minimum, one imaginary mode); the table gives ΔE, ΔH and ΔG of each structure against the lowest ground state, with ΔE‡, ΔH‡, ΔG‡ and the half-life from the lowest TS (GoodVibes quasi-harmonic correction, temperature and standard state adjustable). Above that table, *Each barrier from the minimum next to it* gives every TS against the ground state on either side of it along the dihedral (the nearest one you labelled going down in angle, and going up; the circle wraps round), so you read the barrier to turn each way out of each rotamer without subtracting rows. Studies run beside the search and are listed with it.

**Invert a pyramid** (pyramidal inversion of amines, phosphines, sulfoxides, carbanions; one molecule): on *Tap the atoms*, tap the **three atoms at the base** of the pyramid (the three atoms bonded to the one that inverts), then the **top** (the atom that inverts). The out-of-plane angle base1–base2–base3–top is 0° when the top lies in the plane of the base (the planar TS) and changes sign when the pyramid turns inside out; the current angle is shown, and a centre that is already (nearly) planar, or a base atom not bonded to the top, is refused with the reason. The scan takes this angle from the structure as drawn through 0° to its mirror value (21 points, everything else relaxed). Its first point is optimised as the **pyramid**; the **inverted pyramid** starts as the pyramid's mirror image (reflected through the plane of the base), so both sides have the same side-chain conformation and, for a molecule with no other stereocentre, the same energy (with another stereocentre the mirror image would be a different stereoisomer, so the far end of the scan is used instead). Before the TS, a short conformer search holds the centre planar and finds the lowest planar arrangement of the side chains (*Planar conformers*; skipped in a quick search); the TS is optimised from there, following the mode that changes this same angle (the pyramidalization, or umbrella, mode; add *Mode atoms* to steer it further), and checked for one imaginary mode. The IRC then checks that the two sides of the TS are the two pyramids (opposite signs of the angle); if both fall to the same pyramid, it says so. The profile reads pyramid → TS → inverted pyramid. **How far to trust the number:** GFN2-xTB gets small pyramids right (ammonia 5.1 kcal/mol, experiment 5.8; trimethylamine 7.6, experiment about 7.5–8), but makes centres carrying larger groups too flat, and a flatter pyramid has less to climb: triethylamine comes out at about 2 kcal/mol where alkyl amines are typically 6–8, and searching the ethyl conformers does not change that. When the top carries groups larger than methyl, the result says so and treats the barrier as a lower bound; for a number to report, run a DFT single point (or re-optimisation) on the pyramid and the TS. A scan point can be optimised as the TS guess again, and *Edit and re-run* reopens it as an inversion.

**Not happy with the complex or the product?** Open its full-page viewer, move the molecules, close it and press *Optimise this complex/product again*: only that optimisation runs again (and, for the product, its separate molecules), and the same profile is updated. *Undo the edit* restores the computed structure.

You can also **put one of your calculations in its place**: under each of the two, *Or use one of your calculations* lists your finished minima (opt + freq, optimisations, single points, the IRC ends of this search) with the same atoms in the same order, so the picked bonds still point at the right atoms. An opt + freq at the same level (method, solvent, charge, spin, state) with no imaginary frequency is used as it is; anything else is optimised first. The profile follows either way. This works once the search has finished (or was stopped), for searches that start from a scan.

### Any kind of reaction: what to tap
An atom may be in more than one bond, which is what carbenes, nitrenes and other one-atom partners need. The placement of the two reactants follows the bonds you tap: one bond between A and B gives a head-on approach, two bonds sharing an atom an apex approach, two separate bonds a face-to-face approach. Bonds inside one partner (a breaking C–X, a migrating H) are scanned but do not change the placement.

| Reaction | Tap |
|---|---|
| SN2 | Nu···C (forms), C···X (breaks) |
| E2 | base···H (forms), C–H (breaks), C–X (breaks) |
| E1 / SN1 | C–X (breaks), one molecule |
| Giese / radical addition | radical C···alkene C |
| [2+1] carbene or nitrene | carbene C···alkene C1, carbene C···alkene C2 (the same carbene atom twice) |
| [2+2] | C1···C1′, C2···C2′ |
| [4+2] Diels–Alder | diene C1···dienophile C1′, diene C4···dienophile C2′ |
| [3+2] dipolar | dipole end 1···C1′, dipole end 2···C2′ |
| [3,3] Cope / Claisen | C1···C6 (forms), C3–C4 (breaks), one molecule |
| Electrocyclisation | the two termini (forms), one molecule |
| 1,2-shift / rearrangement | migrating atom···new partner (forms), migrating atom–old partner (breaks) |
| C–H insertion (carbene) | carbene C···C, carbene C···H (the same carbene atom twice) |

**Forms or breaks.** Each picked bond is labelled and coloured from the distances: a bond that is there now **breaks** (orange), one that is not **forms** (blue). This is right almost always, but not for a bond that is long now and should still break (a stretched bond in a complex), or a short contact that should form. Tap the label of a bond to switch it: it then says *(switched)*, the scan runs that bond the other way (to +1.6 Å when it breaks, to its bond length when it forms), and the checks, the automatic retries and **Search again with these bonds held** all follow your choice. The same works in Edit and re-run.

### Search settings
Two settings on the last step (and in Edit and re-run), remembered between searches:
- **Search depth.**
  - **Thorough** (the default) tries every candidate point of the scan and starts the retries below if they all fail. With a free worker, the second candidate is optimised alongside the first, so when the first is rejected the next is already running.
  - **Quick** is a first look: a coarser scan (12 points) and one TS attempt. If that is not a clean TS, it says so and stops.
- **If the reaction complex forms a bond**:
  - **Ask me** (the default) flags it, and you decide whether to keep it a complex (see below);
  - **Fix it automatically** re-optimises it as a complex straight away, and the result says it was done. Useful when running many searches: in the benchmark about a quarter of the reaction complexes bonded.

The step also shows the expected time, from the atom count, the map size and the depth: a typical run and a slow one (retries).

### One molecule: where the search starts
A reaction of one molecule (a cyclisation, a rearrangement, a hydrogen shift) has no reaction complex: it starts from the molecule itself, shown as the **starting structure**.
- If you picked the molecule **from a calculation** that is an optimisation with frequencies (opt + freq, no imaginary frequency) at the same level (method, solvent, charge, spin and state), it is used as it is: nothing is optimised again, and the result says "your optimisation, used as it is".
- Otherwise (a SMILES, a drawing, a calculation at another level or edited since), the geometry you gave is optimised with frequencies (opt + freq) and that is the start. The message after you start says which of the two happened.

### On the first excited singlet (S₁)
For photochemistry that runs on S₁ (for example when the triplet biradical is unstable and the reaction goes on from S₁, as in santonin's rearrangement), switch on **Search on the first excited singlet** in the charge and spin step. It is offered for closed-shell molecules (multiplicity 1) that start as one molecule or a complex, and only when excited-state g-xTB (xtb_ST-gxtb) is installed on the server.
- Every calculation of the search runs on S₁: the scan, the ends, the TS and the IRC. S₁ is the HOMO→LUMO open-shell singlet found by ΔSCF (maximum overlap) with excited-state g-xTB, started each time from the S₀ orbitals at the same geometry.
- Frequencies (for the TS check and ΔG) come from a numerical S₁ Hessian, because the program's own Hessian falls back to S₀. That takes 6 × atoms S₁ gradients per structure: allow several minutes for each one, and expect the TS search to be slower than on S₀ (the Hessian is computed once and then updated).
- At every structure S₀ is also computed. If S₁ comes within 0.05 eV of S₀, the calculation has fallen back to the ground state (near a conical intersection, or HOMO→LUMO is not the lowest excitation): it stops and says so.
- The energies in the profile are S₁ energies. The S₁ setting is kept in Edit and re-run and in the next step.

### The S₀/T₁ crossing (MECP)
A triplet (a carbene, a biradical, a ketone in its T₁ state) goes on as a singlet only after intersystem crossing. The crossing happens near the **minimum-energy crossing point (MECP)**: the lowest point where the singlet (S₀) and the triplet (T₁) have the same energy. For one molecule drawn as a triplet (multiplicity 3), **Find the S₀/T₁ crossing (MECP)** is one of the ways to search:
1. the triplet is optimised with frequencies (the **T₁ minimum**);
2. from there, the crossing: at each step both states' energies and gradients are computed with xtb at the same geometry, and the structure moves along Harvey's effective gradient (the energy gap is closed along the difference of the two gradients; the energy is minimised along the seam, with the part along that difference projected out). It ends when the gap is below 0.03 kcal/mol and the forces along the seam are below the usual thresholds;
3. the singlet is optimised with frequencies from the crossing (**S₀ after the crossing**), to show where the molecule goes next.

The result gives both energies at the crossing, the gap and the number of steps, and adds the crossing (as a barrier-like point) and the singlet to the energy profile.

On any finished search that runs on the triplet (for example the first bond of a photochemical [2+2] or Paternò–Büchi reaction), the same crossing is offered from the product (the triplet biradical) or the start.
- **Singlet electronic temperature.** The triplet is open shell (spin-polarised, GFN2-xTB with tblite). A closed-shell singlet describes a singlet biradical badly. A higher electronic temperature for S₀ (500 to 1000 K, Fermi smearing) spreads its electrons over the frontier orbitals and gives an open-shell-like singlet. 300 K is the closed-shell singlet. Use 1000 K for a biradical, and try a higher temperature if the crossing does not converge.
- **Spin–orbit coupling** is not computed (xtb has none). The MECP is where the crossing is most likely, not its rate.
- **CREST has no MECP mode.** This search uses xtb directly, with its own optimiser.
- Validated on methylene (CH₂): the crossing converges in 8 steps with a gap of 0.001 kcal/mol and an HCH angle of 96°, between the singlet's and the triplet's.

### Energy scheme from your calculations
At the bottom of the page, **Energy scheme from your calculations** draws a diagram from finished calculations you pick (opt + freq, TS, optimisation or single point), up to 12, in reaction order:
- all must be at the same level (method, solvent, state); once the first is picked, only calculations at its level are offered;
- each can be renamed, moved up or down, or removed; TSs (one imaginary frequency) are drawn as TSs;
- energies are Gibbs energies where frequencies exist, else electronic energies (marked); the energy chooser switches between ΔE, ΔE + ZPE, ΔH and ΔG;
- below the diagram every structure is shown in a small 3D viewer, three per row.

### Retries when a search fails
If the scan or the TS search fails (no maximum, a minimum instead of a TS, a TS whose mode does not move the bonds, a crashed job), CheMTlab tries once more, automatically, with different settings and slightly moved geometries:
- the guess jittered by about 0.05 Å and followed along its lowest mode, with more P-RFO steps;
- the forming bonds 0.1 Å shorter, then 0.1 Å longer;
- an interpolated guess between the two highest scan points;
- a failed scan re-run from a jittered start with fewer steps.

These retries stop at 10 minutes of calculation in total and run only once per search: a search that has already been rescued does not start another round. The progress card shows each attempt and the time used.

How CheMTlab avoids false TSs:
- **The TS guess** is the last local maximum before the steepest energy drop, where the bond really forms. An earlier, higher maximum is usually a conformational change (e.g. a chain folding over) and is only a fallback.
- **A TS whose imaginary mode barely moves the bond** (a torsion, a rotor) is rejected, and the next candidate point is tried automatically. A soft mode (below 100i cm⁻¹) must move the bond for at least half of its motion, and must come from a converged optimisation; otherwise it is a loose complex breathing, not the TS.
- **No barrier, no TS.** When a bond scan only goes downhill (no bump of 1 kcal/mol or more on the way, e.g. a radical adding to an alkene at GFN2-xTB), the search stops and says so: the end of the scan is the product. A TS optimised from such a scan would end in a floppy complex whose two sides are the same structure, never the product. The scan card says the same if you pick a point of it as a TS guess. The first scan point is shown as the reaction complex, and the last point, optimised freely (opt + freq), as the product; if the picked bond comes apart in that optimisation, a note says so. With excited-state g-xTB installed, every point of such a scan also gets a g-xTB single point (the same structures, a better energy). The scan's note then says whether g-xTB sees a barrier there, how high and at what distance, or whether it runs downhill too. The xTB result stands. A barrier at g-xTB means a search at a better level (or DFT on those points) is worth it.
- **A scan past the bond.** When a forming bond is scanned shorter than the bond itself (C···I to 1.4 Å, where C–I is about 2.1 Å), the energy falls to the bond and then only climbs as it is squeezed. That climb is a wall, not a barrier: the scan is read only up to the bond, the product is taken at the bond, and the page warns when you type such an end distance. A TS attempt that ends with no imaginary mode is shown as *Last attempt: not a TS*, and the reaction complex falls back to the start of the scan (or the complex as placed).
- **Spin is kept.** Spin is conserved along a reaction, so the search runs at the lowest total multiplicity the molecules allow together, and every calculation of the search (scan, complex, product, each TS attempt and retry, the held re-optimisations, the IRC) runs at that charge and multiplicity. The next step from an intermediate keeps it too, except a triplet biradical whose bond can only close after intersystem crossing: that step runs as a singlet with smeared occupations, and says so.
  - Two doublet radicals give a singlet: radicals coupling pair their electrons as the bond forms.
  - A triplet meeting a closed-shell molecule stays a triplet: a sensitised [2+2] with triplet styrene, a triplet carbene adding to an alkene.
  - One molecule keeps the multiplicity it was drawn with: a biradical drawn as a triplet is searched as a triplet.
  - The charge and spin step offers the other choices when there are any: **All parallel** (triplet O₂, a high-spin complex), or **Singlet after a crossing**, which runs as a singlet with an electronic temperature of 1000 K so the biradical stays described. The crossing itself is not modelled: use **Find the S₀/T₁ crossing** for it.
  - The server refuses a total multiplicity the reactants cannot reach on one surface (a triplet and a closed-shell molecule sent as a singlet), and a charge and multiplicity that do not fit the number of electrons. A total above the reactants' (a photo-excited T₁ complex of two closed-shell molecules) is allowed.
  - When a product splits into molecules, they share its spin: a triplet that splits into two closed-shell-counting pieces leaves one of them a triplet (the one with the radical centres).
- **A start that falls apart is noticed.** If the reaction complex, or the one molecule you started from, comes apart when optimised freely (a bond the scan was to break later breaks at once, or one molecule ends up as two), it is not a minimum at that charge and multiplicity. The search optimises it again from the same start with those bonds held at their starting length, uses the held structure as the complex, and says what broke. For a singlet biradical (two radical centres, multiplicity 1) the note says to search on the triplet if it comes from a photochemical step, or to use a higher electronic temperature for the singlet biradical: as a closed-shell singlet, a 1,4-biradical cleaves or closes at once.
- **Both sides the same structure:** when the two minima below a saddle point have made the same changes to the picked bonds, no product and no profile are shown, only the note.
- **A saddle whose two sides end in the same structure** is not the reaction's TS. CheMTlab compares the picked bonds on both sides:
  - if nothing changed on either side, it was a conformational change (a chain folding over);
  - if both sides are the product and the mode is soft (below 100i cm⁻¹), it was a rotor in a loose complex.

  Either way the next candidate is tried. If none is left, the search says the reaction may have no barrier at this level.
- **Equivalent atoms count as the picked one.** An E2 base may take the other H of the same CH₂, or an H of another methyl of a tert-butyl group; a nucleophile may use the other O of a carboxylate. Atoms are equivalent when they are topologically the same at the start (same element, and neighbours that are equivalent in turn). This is not reported as an unexpected reaction.
- **1,2-shifts**: the breaking bond's scan ends near the geminal distance (about 2.2 Å for a C–H), because the migrating atom stays next to its old partner. Stretching it the usual 1.6 Å further would pull the atom off the molecule.
- **Broken scan points are dropped.** When xtb's SCF fails to converge it can carry on with an energy hundreds of kcal/mol off. Points more than 400 kcal/mol from the scan's median are removed before the TS guess is picked.
- **SCF trouble** (near-degenerate orbitals: singlet carbenes and nitrenes, diradicals, stretched bonds, diffuse anions): any xtb run that stops because its SCF did not converge is repeated once with Fermi smearing (electronic temperature 2000 K) and more iterations. The job log says so. With a normal HOMO–LUMO gap the smearing changes the energy negligibly. Within one TS optimisation, once a step has needed it, the following steps use it from the start: no failed SCF at every step, and all of the optimisation's energies on the same surface.
- **A TS far above the scan** (more than 15 kcal/mol above its highest point) is another saddle point, not the scanned reaction's, and the next candidate is tried. A relaxed scan's top is close to an upper bound of the barrier along that path.
- **The TS optimiser gives up early** when it has lost the saddle point: no negative curvature for 30 steps in a row (it slid into a minimum). Without this, such runs went on to 120–150 steps; in the benchmark they used 38% of all compute.
- **No barrier**: a 2D map whose lowest path never rises above the start ends the search with "no barrier". A kept complex that lies above the TS is labelled the same way. Both are common for singlet dihalocarbenes and radical–radical steps at the GFN2-xTB level.
- **How well it works:** the [twenty-category benchmark](benchmark-twenty.md) (December 2026) ran 84 reactions at GFN2- and GFN1-xTB.
  - 107 of the 168 searches ended with a checked TS.
  - GFN2-xTB barriers were 3.8 kcal/mol from the references on average.
  - The page lists what fails and the plans to fix it.

Worked example, the 5-hexenyl radical 5-exo cyclisation (open shell):
- **TS:** C···C 2.47 Å, 168i cm⁻¹, the mode on the forming bond.
- **Quasi-IRC:** the reaction complex at 2.68 Å and the cyclopentylmethyl radical at 1.55 Å (ΔE −28.8 kcal/mol).
- **Barrier:** GFN2-xTB puts it near zero, against about 10 kcal/mol from experiment. Like cycloadditions, radical additions need DFT single points on the xTB structures for meaningful barriers.

## Responsiveness
Calculations run at reduced CPU priority (below normal on Windows, nice 10 elsewhere), with a fair share of cores each, so the website stays responsive while xtb works. In development, calculations interrupted by a server restart are resumed automatically.

## Which energy: ΔE, ΔE + ZPE, ΔH or ΔG
Every energy profile (Find a TS, A + B profiles, the mechanism builder) has the same switch:
- **ΔE**: electronic energy.
- **ΔE + ZPE**: at 0 K.
- **ΔH** and **ΔG** (298.15 K, 1 M standard state): with the **quasi-harmonic** corrections on (GoodVibes: Grimme's quasi-RRHO entropy and Head-Gordon's enthalpy, cutoff 100 cm⁻¹) or off (plain harmonic RRHO).

The choice is remembered and applies to every profile. Low-frequency modes make harmonic ΔS too large for floppy complexes, so keep the quasi-harmonic option on unless you need to compare with plain RRHO numbers.

## Find a TS: results, editing and re-running
In **Your calculations**, a TS search is one coloured reaction card. **Energy profile and structures** opens what the search page shows at the end:
- the reaction complex, TS (with its imaginary mode animated) and product side by side;
- the profile;
- the **scan profile**: energy against the scan, in scan order. Points the TS search tried are white.

**Pick your own TS guess from the scan.** If no clean TS came out, or you don't trust the one found, tap the highest point of the scan (or any point nearer the top) to see it in 3D with the bond lengths. Then:
- **Use as TS guess and optimise**: P-RFO from that point, checked for one imaginary mode, then followed down to both sides;
- **Edit this point first**: opens it in Edit and re-run.

The new search keeps the scan, the reaction complex and the product of the search it came from (with or without reactants), so the profile and the IRC check use them. For a rotation from an older search, a scan point or the TS optimised again is a rotational TS (no IRC), shown on the same rotational curve; Edit and re-run then reopens it as a rotation with the same step and direction.

If the highest point is at the start or end of the scan, the real top may lie beyond it, so extend the scan range.

**Edit and re-run** reopens the search with everything filled in and the start structure in 3D, with the same tools as when you set it up:
- where to start: the original geometry, the reaction complex found, the TS found (refined directly) or a scan point;
- **Move a piece**: tap an atom to choose its molecule, then shift or turn it;
- **Change the bonds** (or the dihedral): tap the atoms again;
- a slider per bond between two pieces brings them to the distance you want;
- each bond's scan range (it starts from the distance in the structure unless you type another) and the number of scan points;
- level (GFN2/GFN1), solvent, charge and spin.

Finished reactant calculations are reused when nothing that affects them changed. The new search is a new card; the old one stays.

### Map both bonds (2D scan)
With exactly two bonds picked, **Map both bonds (2D scan)** (in step 3, or in Edit and re-run) scans them independently on a grid (6 × 6 to 12 × 12) instead of moving them together. Every cell is a constrained optimisation. Each row starts from the row before it, so a grid costs about n² scan points.
- The map shows the **lowest path** from the start corner to the product corner: the way over the mountain pass whose highest point is lowest. It also shows the path's **saddle points** (◆, the TS guesses) and its **intermediates** (I).
- The reaction is called:
  - **concerted** if one saddle has both bonds about equally far;
  - **asynchronous** if one saddle has one bond clearly ahead;
  - **stepwise** if an intermediate sits between two saddles;
  - **barrierless** if nothing on the path rises above the start.
- The TS search starts from the highest saddle and follows the bond that changes most across it. Further saddles are tried if it fails.
- Tap any cell to see it in 3D and use it as a TS guess. **TS1/TS2** jump to the saddles of a stepwise path.

Use it when moving both bonds together would force a synchronous path the reaction does not take, for example:
- triplet carbenes (one bond forms, the diradical turns, then the ring closes);
- polar [2+2] and [3+2] reactions with a zwitterion;
- a [2+1] that seems to give only a single adduct.

### When the reaction complex is not a complex
The two sides of a TS are told apart by their **bonds**, not by their distances. For each bond you picked, CheMTlab compares both sides with the start structure:
- The **reaction complex** must have every picked bond as at the start.
- The **product** has them changed.

A shallow complex well (common for carbene, radical and cycloaddition complexes) often lets the downhill optimisation run straight into a product. The result is then flagged: *"The reaction complex is not a complex"*, with the bonds that formed already. Nothing is changed until you choose:
- **Keep it a complex** re-optimises that side with the new bonds held apart (at the TS distance + 0.5 Å, and at least 1.4 × the bond length), then releases them:
  - if it stays apart, that free complex is used;
  - if it bonds again, there is no complex minimum at this level, so the held structure (frequencies computed while held) is kept and labelled as constrained.

  The profile and the reaction-complex card update by themselves.
- Or leave it as it is, or use Edit and re-run (for example, start further apart, or use the 2D scan).

Bonds that change outside the ones you picked (an unexpected reaction) are listed too. **Search again with these bonds held** starts the same search with those bonds held at their starting length through the scan, so the side reaction cannot run. The TS and both ends are then optimised freely, so check them again.

### Intermediates: the next step
If the product side still has picked bonds unchanged (a single adduct instead of the cyclopropane, a zwitterion, a carbocation), it is an **intermediate**. The result says so, and **Find the next TS from it** opens Edit and re-run with:
- the intermediate as the start;
- the bonds still to change already picked;
- charge and spin carried over.

It adapts to what the intermediate is:
- **one molecule**: an intramolecular step, scanned as it is;
- **separate molecules** (an ion pair, a radical and a molecule): move them, or bring two together with the distance slider, before scanning.

The form opens ready to pick bonds: tap two atoms for each bond that forms or breaks next, then **Start the next search**. Choosing "Product found (next step)" by hand in Edit and re-run also clears the old bonds, so you pick the new ones.

The new search has its own scan, TS and profile, starting from the intermediate. The same button is offered on any finished search ("A further step?") for a product that reacts on.

**The bonds of the steps before stay made.** The bonds an earlier step formed or broke are held through the next scan (they are listed in the form). Without this, a stepwise closure from an intermediate could undo the first step instead (the intermediate falls back apart to the reactants).

**From a triplet biradical (photochemistry).** When the intermediate is a triplet biradical in one piece (the 1,4-biradical of a Paternò–Büchi or photo [2+2] reaction), the ring can only close on the singlet, after intersystem crossing. The form then says so, names the two radical centres and starts the next step:
- as a **singlet** (multiplicity 1);
- with a **singlet electronic temperature of 1000 K** (see the crossing above), so the singlet biradical is described as open shell instead of falling apart as a closed-shell structure;
- with the first step's bond held.

Use **Find the S₀/T₁ crossing** on the triplet search for where the crossing itself lies.

### Structures that change their bonds when optimised
The complex and the product are optimised freely. When that changes bonds you did not pick (a complex whose partners bond, a biradical that falls back apart, a ring that opens), the free structure is not the one the scan describes:
- **the start or complex**: it is optimised again with those bonds (and the picked ones) held as they were, and the card says which bonds changed and that they are held;
- **the product**: when it loses a picked bond, or a bond an earlier step made, it is optimised again with those bonds held as at the end of the scan, labelled *(held)*. The free structure stays in the list as *product, bonded*. A product that only splits into molecules (a leaving group goes) is normal and is not held.

**E/Z and R/S.** The 3D start keeps the configuration you drew: double bonds keep their E/Z while drawn conformations (s-cis, s-trans) are imposed, and a conformer whose E/Z or R/S changed is not used. If the optimisation of the start still changes a configuration (away from the bonds that react), the start card says which one (for example *C3=C4: Z → E*).

### Several TS attempts, soft modes and the IRC check
A thorough search can end with several TS attempts with exactly one imaginary mode each, for example the first one set aside because its mode did not move the picked bonds, and the next one accepted.
- When there is more than one, a **TS attempts** selector appears above the structures. Each is listed with its code, imaginary frequency, whether the mode is off the picked bonds, its IRC check and its energy relative to the one in use. Choose one: the TS card, the energy profile and the barrier use it, and the choice is saved with the search.
- **An attempt with one imaginary mode is never thrown away.** If it was set aside and no better one comes, it is still used (its energy goes into the profile), with a warning. When the mode is soft (below 100i cm⁻¹), the warning reads: *Only a soft imaginary mode was found (23i cm⁻¹). This may be a low-barrier TS or a conformational saddle point: use it with care.*
- **The IRC check always runs**, on every attempt with one imaginary mode, also on those set aside. It is a check only: it flags, and never rejects a TS.


## Exporting
- **Charts** (profiles, plots): *Export* gives the numbers as CSV (every energy type for profiles) or the picture as PNG or SVG.
- **3D views**: the download button gives:
  - a PNG;
  - the structure (.xyz) and the cube file (.cube);
  - a **ChimeraX bundle**: a zip with the structure, the cube and `open_in_chimerax.cxc`. Unzip it and open the .cxc in ChimeraX to get the same isosurfaces (same isovalue and colours).

## 3D viewer page
**Chemistry → 3D viewer** puts the structure editor next to the 3D stage:
- **Draw, and the 3D follows:** about a second after each change, the drawing is rebuilt in 3D (RDKit ETKDG + MMFF, as in the studio) as the *live* model. You can turn this off and use **Show in 3D** instead.
- **SMILES, name or CAS:** type one and press Enter (or paste from ChemDraw) to draw it and show it.
- **Keep a copy as a separate model:** freezes the current structure, so you can draw the next one and compare them.
- **Import:** the panel on the right opens pdb, mmCIF, sdf, mol2, xyz, cube and other files (open, drop or paste). The command line is the same as in the full-page viewer below.
- **Sizes:** drag the bar between the editor and the 3D to resize them (double-click it to reset). On narrow screens, the bar under the editor changes its height. Sizes are remembered.
- **Full window:** editor and 3D fill the whole screen; Esc or *Exit full window* returns.
- **Several molecules side by side:** each structure gets its own carbon colour. New structures are placed next to the others instead of on top of them. Several molecules drawn in the editor (or in one file) become separate structures, each placed apart, and each keeps its place while you edit the drawing. Choose **Move one structure** or **Turn one structure** in the tool rail, then grab a structure and drag it: only that structure moves, for example to dock a ligand by hand or to overlay two conformers. **Rotate the view** goes back to turning the whole scene. Exports (ChimeraX, structure files) use the new positions.

## Full-page 3D viewer
The expand button on any 3D view opens a full-page viewer. A reaction complex opened from **Tap the atoms** (or from the re-run editor) comes in as one structure per molecule, each where it was: move or turn each one on its own, and when you close the viewer the small view, the bond distances and the search use the new positions (**Undo that** goes back).
- **Tool rail on the stage** (left): rotate the view, move or turn one structure, style, surface, labels, outline (drawing look), background (soft, white, dark, black), fit in view and spin. Top right: picture, ChimeraX and the side-panel button. The side panel has the model list (show, hide, style, centre, close), Import and the command list; on narrow stages it floats over the 3D and opens with that button.
- **Import**: open, drop or paste pdb, mmCIF, sdf/mol, mol2, xyz, cube, pqr and gro files. Several models can be open at once; each can be shown, hidden or closed. Cube files become volumes with a level slider, mesh or surface, and ± lobes.
- **Command line**, with a small ChimeraX-like set:
  - `style ball|stick|sphere|line`, `cartoon`;
  - `color <colour>|byelement|byhetero|rainbow|bychain`;
  - `show`/`hide [atoms|surfaces|models]`, `label`/`~label`;
  - `distance`, `angle`, `torsion`;
  - `surface`/`~surface`, `transparency`;
  - `volume level 0.03`, `volume style mesh`;
  - `set bgColor`, `view`, `turn y 90`, `roll`/`stop`, `zoom`;
  - `close`, `save name.png` or `save name.cxc`, `help`.
- **Specs**: `#2` (model), `@5` or `@3-7` (atom numbers from 1), `C` (element), `:12` or `:ALA` (residue), `/A` (chain), `protein`, `ligand`, `solvent`. Clicking an atom adds it to the command line. ↑ and ↓ recall earlier commands, and `;` separates several commands.

## Excited states: which orbitals
Under the S₁ character, the main S₀→S₁ excitations (sTDA weights) are drawn as pairs of orbitals at the S₀ geometry: the orbital the electron leaves (for example the HOMO, n or π) and the one it goes to (the LUMO, π*). They sit next to the T₁ spin density. Charge transfer shows as lobes on different parts of the molecule.

## Stopping a calculation
Anything still queued, waiting or running can be stopped:
- in **Your calculations**, the red stop button on a card (tap it, then confirm with the second tap). It stops the card's running and queued calculations, and the later steps of a workflow that wait for them;
- on a reaction card from the TS finder, and on the search itself (**Stop this search**), it stops the whole search: every calculation of it still queued or running, and nothing more starts (no retry, no next stage).

The program is ended at once (g-xTB with its WSL process too), and the calculation is marked "Stopped by you." What had finished is kept. A stopped TS search can be started again with Edit and re-run.

## Deleting several calculations at once
In **Your calculations**, **Select** puts a tick box on every card. Then:
- tick the cards to delete, or **Select all**;
- **Move to the bin** moves the ticked ones;
- **Delete all** moves every calculation except the ones pinned with **Keep**, after you confirm.

Each card goes with the rest of its TS search or workflow. Anything still running stays where it is, with the rest of its card. Nothing is erased: the bin keeps them for 48 hours, and **Restore** brings them back.

## Weekly clean-up of Your calculations
Calculations finished more than 7 days ago go to the bin by themselves. The clean-up runs every few hours and treats a workflow or reaction as one unit. They stay in the bin for 7 days, against 48 hours for ones you delete yourself, and can be restored. Never moved:
- anything pinned with **Keep** (the pin on each card);
- anything linked to a lab book;
- anything used in a saved mechanism;
- anything still running.

Turn it off for yourself with the switch in the bin.
