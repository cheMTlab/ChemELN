# Structure studio & computational chemistry

**Chemistry → Structure studio**:
- **Input**: draw in the editor, or paste. In ChemDraw, select the structure and press Ctrl/Cmd+C, then paste into the box. CDXML, molfile, SMILES and InChI are recognised automatically.
- **Identifiers**: canonical, isomeric and Kekulé SMILES, InChI, InChIKey, formula, molar and exact mass, logP, TPSA, H-bond donors and acceptors, rotatable bonds. Each one has a Copy button.
- **3D geometry**: RDKit ETKDGv3 generates several conformers and MMFF94 (or UFF) optimises them; the studio keeps the lowest-energy one. You can download it as XYZ or SDF.
- **ORCA input**: method (r2SCAN-3c, B97-3c, B3LYP-D3BJ, ωB97X-D3, DLPNO-CCSD(T)…), basis set, task (SP, Opt, Opt Freq, OptTS, NMR), CPCM solvent, cores and memory.
- **Gaussian input**: method, basis set, task, D3(BJ) dispersion, SMD solvent, `%nprocshared`, `%mem`, `%chk`.
- **Charge and multiplicity** come from the structure (formal charges, radicals), and you can override them.

## Local xtb and CREST jobs
If the server has the free **xtb** (GFN2 optimisation) and **CREST** (conformer search) programs from the Grimme group, you can start jobs from the studio:
- they run in the background worker, at most 3 per person at a time and 200 atoms per structure;
- results come back as an optimised XYZ, the energy, and for CREST the conformer ensemble, with the log file.

**Administrators**: put the Linux binaries of `xtb` and `crest` in `compute/bin/` next to `docker-compose.yml`. That folder is mounted into the backend and worker containers. Restart the stack. The studio detects the programs automatically.

Without the programs, the studio still shows the exact command lines to run on any machine.
