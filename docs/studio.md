# Comp-chem studio

**Chemistry → Comp-chem studio**:
- **Input**: draw in the editor, or paste. In ChemDraw, select the structure and press Ctrl/Cmd+C, then paste into the box. CDXML, molfile, SMILES and InChI are recognised automatically.
- **Identifiers**: canonical, isomeric and Kekulé SMILES, InChI, InChIKey, formula, molar and exact mass, logP, TPSA, H-bond donors and acceptors, rotatable bonds. Each one has a Copy button.
- **3D geometry**: RDKit ETKDGv3 generates several conformers and MMFF94 (or UFF) optimises them; the studio keeps the lowest-energy one. You can download it as XYZ or SDF.
- **ORCA input**: method (r2SCAN-3c, B97-3c, B3LYP-D3BJ, ωB97X-D3, DLPNO-CCSD(T)…), basis set, task (SP, Opt, Opt Freq, OptTS, NMR), CPCM solvent, cores and memory.
- **Gaussian input**: method, basis set, task, D3(BJ) dispersion, SMD solvent, `%nprocshared`, `%mem`, `%chk`.
- **Charge and multiplicity** come from the structure (formal charges, radicals), and you can override them.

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
