# Comp-chem studio

**Chemistry → Comp-chem studio**:
- **Input**: draw in the editor, or paste. In ChemDraw, select the structure and press Ctrl/Cmd+C, then paste into the box. CDXML, molfile, SMILES and InChI are recognised automatically.
- **Identifiers**: canonical, isomeric and Kekulé SMILES, InChI, InChIKey, formula, molar and exact mass, logP, TPSA, H-bond donors and acceptors, rotatable bonds. Each one has a Copy button.
- **3D geometry**: RDKit ETKDGv3 generates several conformers and MMFF94 (or UFF) optimises them; the studio keeps the lowest-energy one. You can download it as XYZ or SDF.
- **ORCA input**: method (r2SCAN-3c, B97-3c, B3LYP-D3BJ, ωB97X-D3, DLPNO-CCSD(T)…), basis set, task (SP, Opt, Opt Freq, OptTS, NMR), CPCM solvent, cores and memory.
- **Gaussian input**: method, basis set, task, D3(BJ) dispersion, SMD solvent, `%nprocshared`, `%mem`, `%chk`.
- **Charge and multiplicity** come from the structure (formal charges, radicals), and you can override them.

## Layout
- **Top:** the editor, the paste box and the identifiers. The stereo / radical panel sits under the editor.
- **Calculations card** (always visible), with these tabs:
  - **Find conformations**: conformer search, opt, freq, single points, scans, rotational barriers.
  - **Find a TS**.
  - **Find an excited-state property**: redox potentials and triplet energy for photocatalysis, UV-Vis/emission, BDEs.
  - **DFT inputs**.
  - **Your calculations**.

The tabs that need a structure say so. They also work from a geometry taken from any finished calculation (**Use → Start a new workflow from here**).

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
- Functional, with dispersion matched to it (D3BJ, D3ZERO/GD3 for M06-2X, none for ωB97X-D/composites). Composite methods (r2SCAN-3c, ωB97X-3c…) carry their own basis.
- Basis set, CPCM or SMD solvent, cores and memory.
- Task: Opt + Freq, OptTS + Freq (exact Hessian at the start), IRC, single point, TD-DFT, NMR.
- Open shells become UKS / U-functional automatically.

A TS calculation pre-selects OptTS, and the xtb solvent is carried over.

## Lab book
**Add to lab book** links a calculation, together with its whole workflow or reaction, to one of your experiments. The experiment page then lists it under **Calculations**, with energies, imaginary frequencies, the method and XYZ downloads, and everyone who can read the experiment sees it. Signed experiments cannot get new links.

## Stereochemistry, conformations, radicals and charges
After **Convert** or **Use drawing**, a panel shows the structure with atom numbers and CIP labels. It lists every stereocentre (R/S) and every stereogenic double bond (E/Z), using RDKit's new CIP labeller.
- **Conformations a SMILES cannot hold** are read from your drawing and can be flipped with one tap:
  - **s-cis / s-trans** of dienes, enones, enals and other conjugated single bonds;
  - **Z / E** of amides and esters (Z = C=O and the N/O substituent on the same side: the usual "trans" peptide and the s-cis ester).

  They are kept in the 3D geometry (torsion-restrained MMFF) and checked after the first optimisation. A conformer search explores them freely.
- **Radical ion or triplet:** one tap sets charge ±1 with multiplicity 2, or a triplet, without touching any hydrogen. This is the state after a SET oxidation or reduction, or an excitation.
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

The two downhill optimisations from a TS are named reaction complex and product once both finish. **Energy profile** opens the ΔG/ΔE diagram for that reaction.

## Rotational barriers
The **Rotational barrier** tab estimates how hard it is to turn a bond, which tells you, for example, whether a biaryl will exist as separable atropisomers or whether an amide shows two rotamers in the NMR.
- The studio lists the bonds that can rotate, with biaryl axes and amide C–N bonds first, and draws the structure with atom numbers.
- **Quick estimate (MMFF94)** runs a relaxed scan in a few seconds: the chosen dihedral is held at each angle (5–30° steps) while everything else relaxes, scanning forwards and backwards to avoid getting stuck.
- You get the energy curve, the barrier in kcal/mol and kJ/mol, the transition-state angle and the half-life of rotation at 25 °C (Eyring equation).
- The **barrier** is the lower of the two ways round. A 2,2'-disubstituted biaryl usually racemises through the anti transition state, not the syn one.
- **Atropisomer class** follows LaPlante: class 1 below 20 kcal/mol (interconverts within a minute), class 2 from 20 to 30 kcal/mol (minutes to years: check by chiral HPLC), class 3 above 30 kcal/mol (stable, separable).
- **Under your conditions**: give the reaction temperature and time to see the half-life there and how much ee an enantiopure atropisomer keeps (ee decays as e^(−2kt)). Give the shift difference between the two rotamers' signals (e.g. 0.05 ppm at 400 MHz = 20 Hz) to get the **coalescence temperature** and whether the 25 °C NMR spectrum shows two sets of signals, broad peaks or one averaged set.
- **Run with xtb (GFN2)** sends the same scan to the server as a background job when xtb is installed. Use **curve** in the job list to plot it.

Force-field barriers are rough: MMFF94 tends to overestimate hindered biaryls (2,2'-dimethylbiphenyl: about 23 kcal/mol here against about 18 measured) and underestimate amides. The electronic energy stands in for ΔG‡, with no entropy and no solvent. Use the numbers to rank structures and to decide what to calculate properly with xtb or DFT.

## Local xtb and CREST jobs
If the server has the free **xtb** and **CREST** programs from the Grimme group, you can start these jobs from the studio: xtb **single point** (energy, HOMO–LUMO gap), **optimisation**, **optimisation + frequencies** (free energy, zero-point energy, and a check that the structure is a true minimum with no imaginary frequencies), the **relaxed dihedral scan** described above, and the CREST **conformer search**.
- they run in the background worker, at most 3 per person at a time and 200 atoms per structure;
- results come back as an optimised XYZ, the energy, and for CREST the conformer ensemble, with the log file.

**Administrators**: put the Linux binaries of `xtb` and `crest` in `compute/bin/` next to `docker-compose.yml`. That folder is mounted into the backend and worker containers. Restart the stack. The studio detects the programs automatically.

Without the programs, the studio still shows the exact command lines to run on any machine.


## Workflows (multi-step xtb jobs)
The **xtb workflows** tab chains calculations the way a computational chemist does: each step starts automatically from the previous step's result.
- **Steps**: single point, optimisation, optimisation + frequencies, **frequencies at the given geometry** (no optimisation: the check for a transition state), relaxed dihedral scan, and the CREST conformer search. Up to six steps.
- **Where the next step starts**: the previous step's result (optimised or lowest structure), or its **highest-energy frame**, e.g. the maximum of a scan as a TS guess.
- **Settings for the whole workflow**: method (GFN2-xTB, GFN1-xTB, GFN0-xTB, GFN-FF), implicit solvent (ALPB), charge and multiplicity; per step the convergence level, the scan dihedral and points, the CREST energy window.
- **Templates**: Opt → Freq; Conformers → Opt → Freq; Scan → TS check (frequencies at the scan maximum); Opt → single point with GFN1 as a cross-check.
- If a step fails, the steps after it are stopped and marked.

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
- the **GoodVibes correction** (on by default): quasi-harmonic thermochemistry with the same formulas and defaults as GoodVibes (Luchini et al., F1000Research 2020). That means Grimme's quasi-RRHO entropy and Head-Gordon's enthalpy for modes below the cutoff (100 cm⁻¹), at any temperature, with a 1 M or 1 atm standard state. Turn it off to see the plain rigid-rotor harmonic-oscillator values. For water and ethane the harmonic values match xtb's own thermochemistry to 0.01 kcal/mol.

### Scans of bonds and angles
A scan can follow a **bond** (2 atoms, from/to in Å), an **angle** (3 atoms) or a **dihedral** (4 atoms). Pick the atoms by clicking them in the 3D picker. A bond scan from the separated to the bonded distance is the quickest TS guess for an addition, a radical attack, a cyclisation or a migration. It reports the barrier from the start, the energy at the end, and the highest point as the TS guess. The template **Bond scan → TS → Freq** does it in one go.

### Radicals and open-shell species
Set the multiplicity (2 for a radical, 3 for a triplet) and switch on **Open shell: spin-polarised**, which uses spin-polarised xTB (tblite).

### Reactivity
- **Fukui indices** (condensed): f⁰ for radical attack, f⁺ for nucleophilic attack, f⁻ for electrophilic attack. The most reactive atoms are listed and coloured in 3D.
- **Vertical IP / EA** with the derived electronegativity, hardness and electrophilicity index.

### Photocatalysis
The **Photocatalysis** tab optimises the ground state, the radical cation, the radical anion and the lowest triplet (spin-polarised, with frequencies, in implicit solvent). From the quasi-harmonic free energies it gives:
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

## Properties: BDE, redox potentials, excited states
The **Properties** tab of the Comp-chem studio:
- **Bond dissociation energies:** click two bonded atoms to add a bond (up to six). Each bond is cut homolytically. The parent and both radicals (spin-polarised doublets) are optimised with frequencies; identical fragments are computed once, and single atoms such as H• and Cl• get a single point plus 5/2 RT. You get BDE as ΔH₂₉₈, ΔG₂₉₈ and ΔE, with the weakest bond highlighted. For HAT selectivity, pick every C–H bond of a substrate.
- **Redox potentials:** the photocatalyst profile. It gives E(ox), E(red), the triplet energy and the excited-state potentials vs SCE, on a redox ladder.
- **Excited states:**
  - S₀ and T₁ are optimised with frequencies, giving the adiabatic triplet energy and E₀₋₀.
  - Cross single points give the vertical S₀→T₁ gap and the **phosphorescence** estimate (vertical T₁→S₀ at the T₁ geometry).
  - With **sTDA-xTB** installed (`stda` and `xtb4stda` on the server, Linux), you also get the **UV-Vis spectrum** (excitations broadened into a spectrum, λmax) and a **fluorescence** estimate. The fluorescence uses the S₁ energy at the T₁ geometry as a stand-in for the relaxed S₁.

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

## Find a TS (step by step)
**Calculations → Find a TS** finds a transition state in four touch-friendly steps:
1. **What do you have?** Two reactants (draw, type or pick from your calculations), one molecule (intramolecular), a reaction complex you already computed, or a TS guess.
2. **How to look for it?** Bonds that form or break (one or several, concerted), rotate around a bond (a dihedral), or optimise the guess directly.
3. **Tap the atoms** in 3D, two per bond, up to four bonds. CheMTlab works out whether each bond forms or breaks and proposes its end distance (editable per bond); for two reactants, sliders set their distance and orientation.
4. **Find it.** One button runs the whole chain, each step starting by itself:
   - the separated reactants (for the profile);
   - a relaxed scan;
   - P-RFO from the best scan point, verified to have exactly one imaginary mode;
   - a check that this mode really moves the forming or breaking bond(s);
   - a quasi-IRC: the TS displaced along the imaginary mode both ways and optimised;
   - the minima labelled reaction complex and product, and the profile.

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

### Retries when a search fails
If the scan or the TS search fails (no maximum, a minimum instead of a TS, a TS whose mode does not move the bonds, a crashed job), CheMTlab tries once more, automatically, with different settings and slightly moved geometries:
- the guess jittered by about 0.05 Å and followed along its lowest mode, with more P-RFO steps;
- the forming bonds 0.1 Å shorter, then 0.1 Å longer;
- an interpolated guess between the two highest scan points;
- a failed scan re-run from a jittered start with fewer steps.

These retries stop at 10 minutes of calculation in total and run only once per search: a search that has already been rescued does not start another round. The progress card shows each attempt and the time used.

How CheMTlab avoids false TSs:
- **The TS guess** is the last local maximum before the steepest energy drop, where the bond really forms. An earlier, higher maximum is usually a conformational change (e.g. a chain folding over) and is only a fallback.
- **A TS whose imaginary mode barely moves the bond** (a torsion, a rotor) is rejected, and the next candidate point is tried automatically.

Worked example, the 5-hexenyl radical 5-exo cyclisation (open shell):
- **TS:** C···C 2.47 Å, 168i cm⁻¹, the mode on the forming bond.
- **Quasi-IRC:** the reaction complex at 2.68 Å and the cyclopentylmethyl radical at 1.55 Å (ΔE −28.8 kcal/mol).
- **Barrier:** GFN2-xTB puts it near zero, against about 10 kcal/mol from experiment. Like cycloadditions, radical additions need DFT single points on the xTB structures for meaningful barriers.

## Responsiveness
Calculations run at reduced CPU priority (below normal on Windows, nice 10 elsewhere), with a fair share of cores each, so the website and the local assistant stay responsive while xtb works. In development, calculations interrupted by a server restart are resumed automatically.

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

If the highest point is at the start or end of the scan, the real top may lie beyond it, so extend the scan range.

**Edit and re-run** reopens the search with everything filled in and the start structure in 3D, with the same tools as when you set it up:
- where to start: the original geometry, the reaction complex found, the TS found (refined directly) or a scan point;
- **Move a piece**: tap an atom to choose its molecule, then shift or turn it;
- **Change the bonds** (or the dihedral): tap the atoms again;
- a slider per bond between two pieces brings them to the distance you want;
- each bond's scan range (it starts from the distance in the structure unless you type another) and the number of scan points;
- level (GFN2/GFN1), solvent, charge and spin.

Finished reactant calculations are reused when nothing that affects them changed. The new search is a new card; the old one stays.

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
The expand button on any 3D view opens a full-page viewer:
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

## Weekly clean-up of Your calculations
Calculations finished more than 7 days ago go to the bin by themselves. The clean-up runs every few hours and treats a workflow or reaction as one unit. They stay in the bin for 7 days, against 48 hours for ones you delete yourself, and can be restored. Never moved:
- anything pinned with **Keep** (the pin on each card);
- anything linked to a lab book;
- anything used in a saved mechanism;
- anything still running.

Turn it off for yourself with the switch in the bin.
