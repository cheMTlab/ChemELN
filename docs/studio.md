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
