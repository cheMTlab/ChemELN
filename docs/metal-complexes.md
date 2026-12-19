# Metal complexes and salts

CheMTlab reads organometallic and coordination compounds the way a chemist draws them, keeps the metal inside its ligands in 3D, and treats a salt as one species.

## Drawing a complex
Draw the bonds from the metal to its ligands as plain single bonds; you do not need a special bond type. CheMTlab works out what each bond is:
- **Neutral donors** (NH₃, H₂O, pyridine, bipyridine, phosphines, CO, nitriles, alkenes, arenes) keep their own hydrogens: NH₃ on platinum stays NH₃ (older versions read it as NH₂, so formula and mass were wrong). These bonds are stored as dative (coordination) bonds, so the drawing shows no valence error on the metal.
- **Anionic ligands** (chloride, methyl, cyanide, carboxylates, alkoxides, acac, hydride, oxo) count towards the metal's oxidation state.
- **Rings and alkenes on a metal** (cyclopentadienyl, benzene, cyclooctadiene, ethylene) are recognised as η-ligands: ferrocene is iron(II) with two Cp⁻ rings.
- What you draw explicitly always wins: a charge on a ligand atom ([OH⁻] instead of water), an explicit hydrogen count, a dative bond.

Each metal gets an **oxidation state**, shown with its name (*iron(II)*), its d-electron count and its coordination geometry. Change the oxidation state and the metal's charge, the complex's charge and the formula change with it.

## Complexes from a CAS number, a name or PubChem
PubChem and most databases store a complex as loose pieces: a bare metal ion next to its ligands, with no bonds between them (Ir(ppy)₃ is three phenylpyridine anions and an Ir³⁺). CheMTlab puts the bonds back whenever such a structure arrives (a CAS or name lookup, a pasted SMILES or molfile, an import):
- cyclometalated carbons, N, P, O and S donors, carbonyls, carbenes, Cp and arene rings and alkenes are bonded to the metal, each to the metal that suits it (in Pd(dppf)Cl₂ the rings go to iron and the phosphorus atoms to palladium);
- each metal is filled up to its usual number of positions (six for Ru(II) and Ir(III), four for Pd(II), Pt(II) and Pd(0) …), chelating ligands first;
- non-coordinating counter-ions (PF₆⁻, BF₄⁻, SbF₆⁻, OTf⁻, BArF⁻ …) and chloride beyond the metal's positions stay separate, as parts of one salt: [Ru(bpy)₃]Cl₂ is one species with two chloride counter-ions;
- a metal whose charge the record left out (Wilkinson's catalyst written as "[Cl-].[Rh]") gets it back, so the complex is neutral.

## 3D structures
The 3D view and the studio build a complex on its coordination geometry: linear, trigonal planar, tetrahedral, square planar, trigonal bipyramidal, square pyramidal, octahedral, pentagonal bipyramidal, square antiprism and tricapped trigonal prism, with sandwich and piano-stool complexes and metal–metal bonds. Chelating donors are placed side by side, trans pairs as drawn.

The structure is then optimised with **GFN-FF** (xtb). When GFN-FF would change the coordination (it tends to fold square-planar d⁸ complexes into tetrahedra), it is run again with the metal's coordination sphere held, and small complexes are tried with **GFN2-xTB**. Without xtb on the server, UFF with the metal–donor distances held is used. Each structure is checked: every metal–donor distance within range, nothing else bonded to the metal, and the coordination geometry recognised again from the coordinates; the result shows in the studio's geometry details. Counter-ions are built on their own and set beside the complex.

## Salts and other species of several parts
A salt, a protonated product with its counter-anion, a hydrate or a complex with its counter-ions is one species: one name-like display ("[C₆H₈N]⁺ Cl⁻", "[C₃₀H₂₄N₆Ru]²⁺ 2 Cl⁻", "CuSO₄ · 5 H₂O"), one formula, one molar mass and one charge balance. If the charges do not add up to zero, CheMTlab says so. In a reaction drawing, draw the ions of one species next to each other without a "+" between them: the lab notebook then counts them as one reagent or product in the stoichiometry, the yield and the inventory.

## Pasting into the structure editor
Ctrl/Cmd+V adds the pasted structure to the drawing; it no longer replaces what was drawn. A copy made inside the editor is pasted by the editor itself, where you click.

## Benchmark
`python manage.py metal_benchmark --write docs/metal-complexes.md` rebuilds this table: 72 complexes drawn the way an editor exports them (every geometry above, chelates, sandwich and piano-stool complexes, an η²-alkene, clusters, charged and two-metal complexes) and 23 catalysts as PubChem returns them for their CAS number (Ir photocatalysts, Ru(bpy)₃Cl₂, Pd(PPh₃)₄, Pd(OAc)₂, Grubbs II, Wilkinson's catalyst, ferrocene, Cu, Ni and Co complexes). *Before* is the plain RDKit reading with ETKDG/MMFF, as CheMTlab did until December 2026; *after* is the method above. Distances are compared with a GFN2-xTB optimisation of each complex (metal–donor atoms; the centre of an η-ring).


In short (December 2026): of the 72 drawn complexes, 18 came out right in 3D before and 72 after; the median metal–donor distance error against GFN2-xTB went from 0.30 Å to 0.07 Å (largest 0.50 Å). Of the 23 PubChem records, none had its metal bonded to its ligands before (median error 8.7 Å: the ligands floated away) and all 23 are built correctly after (median 0.09 Å, largest 0.33 Å). Formula and charge were right for 55 of 95 before (neutral donors read as anions) and for all 95 after.

<!-- benchmark table -->
| | Before | After |
|---|---|---|
| Formula and charge right (of 95) | 55 | 95 |
| 3D: metal inside its ligands, right coordination number and geometry | 18 | 95 |
| Mean metal–donor distance error vs GFN2-xTB | 11.048 Å (n=65) | 0.097 Å (n=92) |

| Complex | Source | Geometry (found in 3D) | Oxidation state | Before: formula / 3D | After: 3D | MAD before → after (Å) | Method |
|---|---|---|---|---|---|---|---|
| diamminesilver(I) | linear | linear | 1 | ✗ / ✗ | ✓ | 0.453 → 0.18 | coordination template + GFN-FF (xtb) |
| dicyanoaurate(I) | linear | linear | 1 | ✓ / ✓ | ✓ | 0.113 → 0.079 | coordination template + GFN-FF (xtb) |
| dichlorocuprate(I) | linear | linear | 1 | ✓ / ✓ | ✓ | 0.083 → 0.12 | coordination template + GFN-FF (xtb) |
| dimethylmercury | linear | linear | 2 | ✓ / ✓ | ✓ | 0.255 → 0.205 | coordination template + GFN-FF (xtb) |
| bis(pyridine)silver(I) | linear | linear | 1 | ✗ / – | ✓ | None → 0.151 | coordination template + GFN-FF (xtb) |
| triiodomercurate(II) | trigonal planar | trigonal planar | 2 | ✓ / ✓ | ✓ | 0.05 → 0.09 | coordination template + GFN-FF (xtb) |
| Fe[N(SiMe3)2]3 | trigonal planar | trigonal planar | 3 | ✓ / ✗ | ✓ | 1.606 → 0.067 | coordination template + GFN-FF (xtb) |
| tris(trimethylphosphine)gold(I) | trigonal planar | trigonal planar | 1 | ✗ / ✗ | ✓ | 0.333 → 0.133 | coordination template + GFN-FF (xtb) |
| tricyanocuprate(I) | trigonal planar | trigonal planar | 1 | ✓ / ✓ | ✓ | 0.215 → 0.029 | coordination template + GFN-FF (xtb) |
| tetrachlorocobaltate(II) | tetrahedral | tetrahedral | 2 | ✓ / ✓ | ✓ | 0.101 → 0.033 | coordination template + GFN-FF (xtb) |
| tetrachlorozincate | tetrahedral | tetrahedral | 2 | ✓ / ✓ | ✓ | 0.17 → 0.017 | coordination template + GFN-FF (xtb) |
| nickel tetracarbonyl | tetrahedral | tetrahedral | 0 | ✗ / – | ✓ | None → 0.043 | coordination template + GFN-FF (xtb) |
| tetrachloroferrate(III) | tetrahedral | tetrahedral | 3 | ✓ / ✓ | ✓ | 0.193 → 0.029 | coordination template + GFN-FF (xtb) |
| tetrakis(acetonitrile)copper(I) | tetrahedral | tetrahedral | 1 | ✓ / ✗ | ✓ | 1.381 → 0.167 | coordination template + GFN-FF (xtb) |
| tetraamminezinc | tetrahedral | tetrahedral | 2 | ✗ / ✓ | ✓ | 0.111 → 0.052 | coordination template + GFN-FF (xtb) |
| titanium tetrachloride | tetrahedral | tetrahedral | 4 | ✓ / ✓ | ✓ | 0.224 → 0.498 | coordination template + GFN-FF, metal core held |
| permanganate | tetrahedral | tetrahedral | 7 | ✓ / ✓ | ✓ | 0.414 → 0.108 | coordination template + GFN-FF (xtb) |
| chromate | tetrahedral | tetrahedral | 6 | ✓ / ✓ | ✓ | 0.333 → 0.066 | coordination template + GFN-FF (xtb) |
| osmium tetroxide | tetrahedral | tetrahedral | 8 | ✓ / ✓ | ✓ | 0.296 → 0.15 | coordination template + GFN-FF (xtb) |
| cisplatin | square planar | square planar | 2 | ✗ / ✗ | ✓ | 0.459 → 0.066 | coordination template + GFN-FF (xtb) |
| transplatin | square planar | square planar | 2 | ✗ / ✗ | ✓ | 0.468 → 0.066 | coordination template + GFN-FF (xtb) |
| tetrachloroplatinate(II) | square planar | square planar | 2 | ✓ / ✗ | ✓ | 0.084 → 0.055 | coordination template + GFN-FF (xtb) |
| tetracyanonickelate(II) | square planar | square planar | 2 | ✓ / ✗ | ✓ | 0.475 → 0.013 | coordination template + GFN-FF, metal core held |
| tetrachloropalladate(II) | square planar | square planar | 2 | ✓ / ✗ | ✓ | 0.097 → 0.029 | coordination template + GFN-FF (xtb) |
| tetrachloroaurate(III) | square planar | square planar | 3 | ✓ / ✗ | ✓ | 0.114 → 0.102 | coordination template + GFN-FF (xtb) |
| Vaska-type IrCl(CO)(PMe3)2 | square planar | square planar | 1 | ✗ / – | ✓ | None → 0.028 | coordination template + GFN-FF (xtb) |
| tetraamminecopper(II) | square planar | square planar | 2 | ✗ / ✗ | ✓ | 0.388 → 0.034 | coordination template + GFN-FF, metal core held |
| bis(glycinato)copper(II) | square planar, chelate | square planar | 2 | ✗ / ✗ | ✓ | 1.232 → 0.107 | coordination template + GFN-FF, metal core held |
| dichloro(ethylenediamine)platinum(II) | square planar, chelate | square planar | 2 | ✗ / ✗ | ✓ | 132.561 → 0.054 | coordination template + GFN-FF (xtb) |
| iron pentacarbonyl | trigonal bipyramidal | trigonal bipyramidal | 0 | ✗ / – | ✓ | None → 0.048 | coordination template + GFN-FF (xtb) |
| pentachlorocuprate(II) | trigonal bipyramidal | trigonal bipyramidal | 2 | ✓ / ✗ | ✓ | 0.151 → 0.208 | coordination template + GFN-FF (xtb) |
| pentacarbonylmanganate(−I) | trigonal bipyramidal | trigonal bipyramidal | -1 | ✗ / – | ✓ | None → 0.057 | coordination template + GFN-FF (xtb) |
| cobalt tetracarbonyl hydride | trigonal bipyramidal | trigonal bipyramidal | 1 | ✗ / – | ✓ | None → 0.059 | coordination template + GFN-FF (xtb) |
| vanadyl acetylacetonate | square pyramidal, chelate | square pyramidal | 4 | ✓ / – | ✓ | None → 0.278 | coordination template + GFN-FF, metal core held |
| tetrachlorooxovanadate(IV) | square pyramidal | square pyramidal | 4 | ✓ / – | ✓ | None → 0.26 | coordination template + GFN-FF, metal core held |
| RuCl2(PMe3)3 | square pyramidal | square pyramidal | 2 | ✗ / ✗ | ✓ | 0.286 → 0.046 | coordination template + GFN-FF (xtb) |
| pentacyanonickelate(II) | square pyramidal | square pyramidal | 2 | ✓ / ✗ | ✓ | 0.572 → 0.062 | coordination template + GFN-FF, metal core held |
| hexaamminecobalt(III) | octahedral | octahedral | 3 | ✗ / – | ✓ | None → 0.081 | coordination template + GFN-FF (xtb) |
| hexacyanoferrate(III) | octahedral | octahedral | 3 | ✓ / – | ✓ | None → 0.077 | coordination template + GFN-FF (xtb) |
| hexacyanoferrate(II) | octahedral | octahedral | 2 | ✓ / – | ✓ | None → 0.031 | coordination template + GFN-FF (xtb) |
| chromium hexacarbonyl | octahedral | octahedral | 0 | ✗ / – | ✓ | None → 0.039 | coordination template + GFN-FF (xtb) |
| molybdenum hexacarbonyl | octahedral | octahedral | 0 | ✗ / – | ✓ | None → 0.045 | coordination template + GFN-FF (xtb) |
| tungsten hexacarbonyl | octahedral | octahedral | 0 | ✗ / – | ✓ | None → 0.012 | coordination template + GFN-FF (xtb) |
| hexaaquairon(II) | octahedral | octahedral | 2 | ✗ / ✓ | ✓ | 0.231 → 0.133 | coordination template + GFN-FF (xtb) |
| hexachloroplatinate(IV) | octahedral | octahedral | 4 | ✓ / ✓ | ✓ | 0.127 → 0.045 | coordination template + GFN-FF (xtb) |
| tris(ethylenediamine)nickel(II) | octahedral, chelate | octahedral | 2 | ✗ / ✗ | ✓ | 1.134 → 0.198 | coordination template + GFN-FF (xtb) |
| tris(ethylenediamine)cobalt(III) | octahedral, chelate | octahedral | 3 | ✗ / ✓ | ✓ | 0.08 → 0.033 | coordination template + GFN-FF (xtb) |
| tris(bipyridine)ruthenium(II) | octahedral, chelate | octahedral | 2 | ✗ / – | ✓ | None → 0.025 | coordination template + GFN-FF (xtb) |
| iron(III) acetylacetonate | octahedral, chelate | octahedral | 3 | ✓ / ✗ | ✓ | 39.176 → 0.122 | coordination template + GFN-FF (xtb) |
| tris(oxalato)chromate(III) | octahedral, chelate | octahedral | 3 | ✓ / ✗ | ✓ | 41.033 → 0.205 | coordination template + GFN-FF (xtb) |
| dichlorobis(ethylenediamine)cobalt(III) | octahedral, chelate | octahedral | 3 | ✗ / ✗ | ✓ | 64.267 → 0.024 | coordination template + GFN-FF (xtb) |
| heptafluorozirconate(IV) | pentagonal bipyramidal | pentagonal bipyramidal | 4 | ✓ / ✓ | ✓ | 0.238 → 0.034 | coordination template + GFN-FF (xtb) |
| pentaaquauranyl(VI) | pentagonal bipyramidal | pentagonal bipyramidal | 6 | ✗ / ✗ | ✓ | – → – | coordination template + GFN-FF, metal core held |
| heptacyanovanadate(III) | pentagonal bipyramidal | pentagonal bipyramidal | 3 | ✓ / – | ✓ | None → 0.096 | coordination template + GFN-FF (xtb) |
| octacyanomolybdate(IV) | 8-coordinate | square antiprismatic | 4 | ✓ / – | ✓ | None → 0.009 | coordination template + GFN-FF (xtb) |
| octafluorozirconate(IV) | 8-coordinate | square antiprismatic | 4 | ✓ / ✓ | ✓ | 0.158 → 0.072 | coordination template + GFN-FF (xtb) |
| nonahydridorhenate(VII) | 9-coordinate | tricapped trigonal prismatic | 7 | ✓ / ✗ | ✓ | 1.18 → 0.177 | coordination template + GFN-FF (xtb) |
| nonaaquaneodymium(III) | 9-coordinate | tricapped trigonal prismatic | 3 | ✗ / ✗ | ✓ | – → – | coordination template + GFN-FF (xtb) |
| ferrocene | sandwich | linear | 2 | ✗ / – | ✓ | None → 0.106 | coordination template + GFN-FF (xtb) |
| ruthenocene | sandwich | linear | 2 | ✗ / – | ✓ | None → 0.049 | coordination template + GFN-FF (xtb) |
| cobaltocenium | sandwich | linear | 3 | ✗ / – | ✓ | None → 0.009 | coordination template + GFN-FF (xtb) |
| bis(benzene)chromium | sandwich | linear | 0 | ✗ / – | ✓ | None → 0.089 | coordination template + GFN-FF (xtb) |
| titanocene dichloride | bent metallocene | tetrahedral | 4 | ✗ / – | ✓ | None → 0.321 | coordination template + GFN-FF, metal core held |
| cymantrene CpMn(CO)3 | piano stool | tetrahedral | 1 | ✗ / – | ✓ | None → 0.05 | coordination template + GFN-FF (xtb) |
| (benzene)chromium tricarbonyl | piano stool | tetrahedral | 0 | ✗ / – | ✓ | None → 0.068 | coordination template + GFN-FF (xtb) |
| CpCo(CO)2 | piano stool | trigonal planar | 1 | ✗ / – | ✓ | None → 0.066 | coordination template + GFN-FF (xtb) |
| Zeise's anion | η2-alkene | square planar | 2 | ✗ / ✗ | ✓ | 0.651 → 0.04 | coordination template + GFN-FF (xtb) |
| dimanganese decacarbonyl | multinuclear | octahedral | 0 | ✗ / – | ✓ | None → 0.024 | coordination template + GFN-FF (xtb) |
| octachlorodirhenate(III) | multinuclear | square pyramidal | 3 | ✓ / ✗ | ✓ | 0.003 → 0.18 | coordination template + GFN-FF, metal core held |
| rhodium(II) acetate | multinuclear, paddlewheel | square pyramidal | 2 | ✓ / ✗ | ✓ | 18.097 → 0.099 | coordination template + GFN-FF (xtb) |
| copper(II) acetate hydrate | multinuclear, paddlewheel | octahedral | 2 | ✗ / ✗ | ✓ | 147.012 → 0.101 | coordination template + GFN-FF (xtb) |
| dicobalt octacarbonyl (bridged) | multinuclear, μ-CO | octahedral | 0 | ✗ / – | ✓ | None → 0.102 | coordination template + GFN-FF (xtb) |
| Bis(eta-cyclopentadienyl) iron | PubChem CAS 102-54-5 | linear | 2 | ✓ / ✗ | ✓ | 7.085 → 0.103 | coordination template + GFN-FF (xtb) |
| Zirconocene, dichloride | PubChem CAS 1291-32-3 | tetrahedral | 4 | ✓ / ✗ | ✓ | 5.11 → 0.035 | coordination template + GFN-FF (xtb) |
| Bis(1,5-cyclooctadiene)nickel | PubChem CAS 1295-35-8 | tetrahedral | 0 | ✓ / ✗ | ✓ | 7.972 → 0.088 | coordination template + GFN-FF (xtb) |
| Copper(II) acetylacetonate | PubChem CAS 13395-16-9 | square planar | 2 | ✓ / ✗ | ✓ | 9.416 → 0.123 | coordination template + GFN-FF, metal core held |
| Ferric acetylacetonate | PubChem CAS 14024-18-1 | octahedral | 3 | ✓ / ✗ | ✓ | 13.525 → 0.122 | coordination template + GFN-FF (xtb) |
| (T-4)-Dichlorobis(triphenylphosphine)cobalt | PubChem CAS 14126-40-0 | tetrahedral | 2 | ✓ / ✗ | ✓ | 7.112 → 0.052 | coordination template + GFN-FF (xtb) |
| Tetrakis(triphenylphosphine)palladium | PubChem CAS 14221-01-3 | tetrahedral | 0 | ✓ / ✗ | ✓ | 23.877 → 0.043 | coordination template + GFN-FF (xtb) |
| Tris[2,2'-bipyridine]ruthenium dichloride | PubChem CAS 14323-06-9 | octahedral | 2 | ✓ / ✗ | ✓ | 23.57 → 0.042 | coordination template + GFN-FF (xtb) |
| Bromopentacarbonylmanganese | PubChem CAS 14516-54-2 | octahedral | 1 | ✗ / ✗ | ✓ | 7.922 → 0.076 | coordination template + GFN-FF (xtb) |
| 1,2-Bis(diphenylphosphino)ethane nickel(II) chloride | PubChem CAS 14647-23-5 | square planar | 2 | ✓ / ✗ | ✓ | 7.636 → 0.168 | coordination template + GFN-FF, metal core held |
| Chlorotris(triphenylphosphine)rhodium(I) | PubChem CAS 14694-95-2 | square planar | 1 | ✗ / ✗ | ✓ | 17.028 → 0.199 | coordination template + GFN-FF, metal core held |
| Dichloro(1,1'-(1,3-propanediyl)bis(1,1-diphenylphosphine-kappaP))nickel | PubChem CAS 15629-92-2 | square planar | 2 | ✓ / ✗ | ✓ | 4.827 → 0.08 | coordination template + GFN-FF (xtb) |
| Cisplatin | PubChem CAS 15663-27-1 | square planar | 2 | ✓ / ✗ | ✓ | 3.071 → 0.107 | coordination template + GFN-FF, metal core held |
| tris(Acetylacetonato)cobalt | PubChem CAS 21679-46-9 | octahedral | 3 | ✓ / ✗ | ✓ | 14.519 → 0.024 | coordination template + GFN-FF (xtb) |
| (1,3-Dimesitylimidazolidin-2-ylidene)(tricyclohexylphosphine)benzylidene ruthenium dichloride | PubChem CAS 246047-72-3 | square pyramidal | 2 | ✓ / ✗ | ✓ | 3.75 → 0.094 | coordination template + GFN-FF (xtb) |
| palladium(II) acetate | PubChem CAS 3375-31-3 | square planar | 2 | ✓ / ✗ | ✓ | 4.021 → 0.332 | coordination template + GFN-FF, metal core held |
| Bis(dibenzylideneacetone)palladium | PubChem CAS 51364-51-3 | tetrahedral | 0 | ✓ / ✗ | ✓ | 26.552 → 0.282 | coordination template + GFN-FF (xtb) |
| Dichloro(p-cymene)ruthenium(II) dimer | PubChem CAS 52462-29-0 | trigonal planar | 2 | ✓ / ✗ | ✓ | 5.577 → 0.043 | coordination template + GFN-FF (xtb) |
| tetrakis(acetonitrile)copper(I) hexafluorophosphate | PubChem CAS 64443-05-6 | tetrahedral | 1 | ✓ / ✗ | ✓ | 16.157 → 0.137 | coordination template + GFN-FF (xtb) |
| (4,4'-Di-tert-butyl-2,2'-bipyridine)bis((2-pyridinyl)phenyl)iridium(III) Hexafluorophosphate | PubChem CAS 676525-77-2 | octahedral | 3 | ✓ / ✗ | ✓ | 24.145 → 0.024 | coordination template + GFN-FF (xtb) |
| (1,1'-Bis(diphenylphosphino)ferrocene)dichloropalladium | PubChem CAS 72287-26-4 | square planar | 2 | ✓ / ✗ | ✓ | 10.875 → 0.17 | coordination template + GFN-FF, metal core held |
| (4,4'-Di-tert-butyl-2,2'-bipyridine)bis[3,5-difluoro-2-[5-trifluoromethyl-2-pyridinyl-kappaN)phenyl-kappaC]iridium(III) Hexafluorophosphate | PubChem CAS 870987-63-6 | octahedral | 3 | ✓ / ✗ | ✓ | – → – | coordination template + GFN-FF (xtb) |
| Ir(ppy)3 | PubChem CAS 94928-86-6 | octahedral | 3 | ✓ / ✗ | ✓ | 17.774 → 0.053 | coordination template + GFN-FF (xtb) |
<!-- benchmark table -->
