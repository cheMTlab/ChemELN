/** Reference tables (values from standard handbooks; rounded). */
import type { TableTool } from './types'

const REF = 'Reference tables'
const t = (id: string, name: string, description: string, columns: string[], rows: (string | number)[][], keywords = ''): TableTool => ({ kind: 'table', id, category: REF, name, description, columns, rows, keywords })

export const tableTools: TableTool[] = [
  t('solvents', 'Common solvents', 'Boiling point, density, polarity and water miscibility.', ['Solvent', 'bp (°C)', 'Density (g/mL)', 'ε (dielectric)', 'Polarity E_T(30)', 'Miscible with water', 'Flash point (°C)'], [
    ['Acetone', 56, 0.791, 20.7, 42.2, 'yes', -20], ['Acetonitrile', 82, 0.786, 37.5, 45.6, 'yes', 2], ['Benzene', 80, 0.877, 2.3, 34.3, 'no', -11],
    ['1-Butanol', 118, 0.810, 17.8, 49.7, 'partly', 35], ['Chloroform', 61, 1.49, 4.8, 39.1, 'no', '—'], ['Cyclohexane', 81, 0.779, 2.0, 30.9, 'no', -20],
    ['Dichloromethane', 40, 1.33, 9.1, 40.7, 'no', '—'], ['Diethyl ether', 35, 0.713, 4.3, 34.5, 'no', -45], ['DMF', 153, 0.944, 36.7, 43.2, 'yes', 58],
    ['DMSO', 189, 1.10, 46.7, 45.1, 'yes', 89], ['1,4-Dioxane', 101, 1.03, 2.2, 36.0, 'yes', 12], ['Ethanol', 78, 0.789, 24.6, 51.9, 'yes', 13],
    ['Ethyl acetate', 77, 0.902, 6.0, 38.1, 'partly', -4], ['Heptane', 98, 0.684, 1.9, 31.1, 'no', -4], ['Hexane', 69, 0.659, 1.9, 31.0, 'no', -22],
    ['Methanol', 65, 0.792, 32.7, 55.4, 'yes', 11], ['2-MeTHF', 80, 0.854, 7.0, 36.5, 'partly', -11], ['MTBE', 55, 0.740, 2.6, 34.7, 'partly', -28],
    ['NMP', 202, 1.03, 32.2, 42.2, 'yes', 91], ['Pentane', 36, 0.626, 1.8, 31.0, 'no', -49], ['2-Propanol', 82, 0.786, 18.3, 48.4, 'yes', 12],
    ['Pyridine', 115, 0.982, 12.4, 40.5, 'yes', 20], ['THF', 66, 0.889, 7.6, 37.4, 'yes', -14], ['Toluene', 111, 0.867, 2.4, 33.9, 'no', 4],
    ['Water', 100, 1.000, 80.1, 63.1, '—', '—'], ['Xylenes', 138, 0.86, 2.4, 33.1, 'no', 27],
  ], 'boiling point density'),
  t('nmr-residual', 'NMR solvent residual peaks', '¹H and ¹³C shifts of deuterated solvents and water (Fulmer et al. 2010).', ['Solvent', '¹H residual (ppm)', '¹³C (ppm)', 'H₂O/HDO (ppm)'], [
    ['CDCl3', 7.26, 77.16, 1.56], ['DMSO-d6', 2.50, 39.52, 3.33], ['CD3OD', 3.31, 49.00, 4.87], ['D2O', 4.79, '—', 4.79],
    ['Acetone-d6', 2.05, '29.84, 206.26', 2.84], ['CD3CN', 1.94, '1.32, 118.26', 2.13], ['C6D6', 7.16, 128.06, 0.40], ['CD2Cl2', 5.32, 53.84, 1.52],
    ['THF-d8', '1.72, 3.58', '25.31, 67.21', 2.46], ['Toluene-d8', '2.08, 6.97, 7.01, 7.09', '20.43, 125.13, 128.0, 128.87, 137.48', 0.43], ['Pyridine-d5', '7.22, 7.58, 8.74', '123.87, 135.91, 150.35', 4.96],
  ], 'deuterated chemical shift'),
  t('cooling-baths', 'Cooling baths', 'Approximate temperatures of common cooling mixtures.', ['Mixture', 'Temperature (°C)'], [
    ['Ice / water', 0], ['Ice / NaCl (3:1)', -20], ['Ice / CaCl2·6H2O', -40], ['Dry ice / ethylene glycol', -15], ['Dry ice / 3-heptanone', -38],
    ['Dry ice / MeCN', -41], ['Dry ice / chloroform', -61], ['Dry ice / ethanol', -72], ['Dry ice / acetone', -78], ['Dry ice / isopropanol', -77],
    ['Liquid N2 / ethyl acetate', -84], ['Liquid N2 / hexane', -94], ['Liquid N2 / methanol', -98], ['Liquid N2 / pentane', -131], ['Liquid N2', -196],
  ], 'low temperature'),
  t('drying-agents', 'Drying agents', 'Capacity, speed and compatibility.', ['Agent', 'Capacity', 'Speed', 'Notes'], [
    ['MgSO4', 'high', 'fast', 'slightly acidic; general use'], ['Na2SO4', 'high', 'slow', 'neutral; gentle'], ['CaCl2', 'high', 'medium', 'not for alcohols, amines, carbonyls'],
    ['CaSO4 (Drierite)', 'low', 'fast', 'neutral; general'], ['K2CO3', 'medium', 'medium', 'basic; not for acids'], ['Molecular sieves 3Å', 'high', 'slow', 'for MeOH, EtOH, MeCN'],
    ['Molecular sieves 4Å', 'high', 'slow', 'THF, DCM, toluene, DMF'], ['CaH2', 'high', 'slow', 'reactive; distillation of amines, DCM'], ['Na / benzophenone', '—', '—', 'ethers, hydrocarbons; fire hazard'],
    ['P2O5', 'high', 'fast', 'very acidic; desiccators'],
  ], 'dry anhydrous'),
  t('pka', 'pKa values (water / DMSO)', 'Approximate pKa of common functional groups (Bordwell / Evans tables).', ['Acid', 'pKa (H2O)', 'pKa (DMSO)'], [
    ['HCl', -7, 1.8], ['TfOH', -14, 0.3], ['H2SO4', -3, 1.4], ['TFA', 0.5, 3.5], ['AcOH', 4.76, 12.3], ['PhCOOH', 4.2, 11.1], ['Pyridinium', 5.2, 3.4],
    ['Phenol', 10.0, 18.0], ['Et3NH+', 10.7, 9.0], ['DBU-H+', 12, 13.9], ['H2O', 15.7, 31.4], ['MeOH', 15.5, 29.0], ['tBuOH', 17, 32.2],
    ['Acetone (α-H)', 19.2, 26.5], ['EtOAc (α-H)', 25, 29.5], ['Malonate (diethyl)', 13, 16.4], ['MeCN', 25, 31.3], ['Terminal alkyne', 25, 28.8],
    ['NH3', 38, 41], ['iPr2NH (LDA)', 36, '—'], ['Toluene (CH3)', 43, 43], ['Benzene', 43, '—'], ['Methane', 50, 56],
  ], 'acidity base selection'),
  t('goods-buffers', "Biological buffers (Good's)", 'pKa at 25 °C and useful pH range.', ['Buffer', 'pKa (25 °C)', 'Useful pH', 'dpKa/dT (/°C)'], [
    ['MES', 6.15, '5.5–6.7', -0.011], ['Bis-Tris', 6.46, '5.8–7.2', -0.017], ['PIPES', 6.76, '6.1–7.5', -0.0085], ['MOPS', 7.20, '6.5–7.9', -0.015],
    ['Phosphate (pKa2)', 7.21, '5.8–8.0', -0.0028], ['HEPES', 7.48, '6.8–8.2', -0.014], ['Tricine', 8.05, '7.4–8.8', -0.021], ['Tris', 8.06, '7.5–9.0', -0.028],
    ['Bicine', 8.26, '7.6–9.0', -0.018], ['CHES', 9.50, '8.6–10.0', -0.011], ['CAPS', 10.40, '9.7–11.1', -0.009], ['Citrate (pKa3)', 6.40, '3.0–6.2', 0],
  ], 'pH biochemistry'),
  t('tlc-stains', 'TLC stains', 'What each stain shows.', ['Stain', 'Visualises', 'Notes'], [
    ['UV 254 nm', 'Aromatics, conjugated systems', 'non-destructive'], ['KMnO4', 'Alkenes, alcohols, oxidisable groups', 'yellow spots on purple'],
    ['Ninhydrin', 'Amines, amino acids', 'heat; purple/pink'], ['Anisaldehyde', 'Nucleophiles, terpenes, sugars', 'heat; coloured spots'], ['CAM (Hanessian)', 'General, alcohols', 'heat; blue spots'],
    ['Iodine', 'General, unsaturated', 'reversible'], ['Vanillin', 'Alcohols, carbonyls', 'heat'], ['Bromocresol green', 'Carboxylic acids', 'yellow on blue'],
    ['DNP', 'Aldehydes, ketones', 'orange spots'], ['Dragendorff', 'Alkaloids, tertiary amines', 'orange'],
  ], 'thin layer chromatography'),
  t('reference-electrodes', 'Reference electrode potentials', 'vs SHE at 25 °C.', ['Electrode', 'E vs SHE (V)'], [
    ['SHE', 0], ['SCE (sat. KCl)', 0.241], ['Ag/AgCl (sat. KCl)', 0.197], ['Ag/AgCl (3 M KCl)', 0.210], ['Hg/HgO (1 M NaOH)', 0.098], ['Fc+/Fc (MeCN, approx.)', 0.63], ['RHE (pH)', '−0.059·pH'],
  ], 'electrochemistry'),
  t('si-prefixes', 'SI prefixes', '', ['Prefix', 'Symbol', 'Factor'], [
    ['peta', 'P', '10¹⁵'], ['tera', 'T', '10¹²'], ['giga', 'G', '10⁹'], ['mega', 'M', '10⁶'], ['kilo', 'k', '10³'], ['milli', 'm', '10⁻³'],
    ['micro', 'µ', '10⁻⁶'], ['nano', 'n', '10⁻⁹'], ['pico', 'p', '10⁻¹²'], ['femto', 'f', '10⁻¹⁵'], ['atto', 'a', '10⁻¹⁸'],
  ]),
  t('constants', 'Physical constants', 'CODATA 2018 exact/recommended values.', ['Constant', 'Symbol', 'Value'], [
    ['Avogadro', 'N_A', '6.02214076 × 10²³ mol⁻¹'], ['Gas constant', 'R', '8.314462618 J/(mol·K)'], ['Faraday', 'F', '96485.33212 C/mol'], ['Planck', 'h', '6.62607015 × 10⁻³⁴ J·s'],
    ['Boltzmann', 'k_B', '1.380649 × 10⁻²³ J/K'], ['Speed of light', 'c', '299792458 m/s'], ['Elementary charge', 'e', '1.602176634 × 10⁻¹⁹ C'], ['1 Hartree', 'E_h', '627.5095 kcal/mol = 27.2114 eV'],
  ]),
  t('antibiotics', 'Antibiotic working concentrations', 'Typical stock and working concentrations for E. coli.', ['Antibiotic', 'Stock', 'Solvent', 'Working (µg/mL)'], [
    ['Ampicillin', '100 mg/mL', 'water', 100], ['Carbenicillin', '100 mg/mL', 'water', 100], ['Kanamycin', '50 mg/mL', 'water', 50], ['Chloramphenicol', '34 mg/mL', 'ethanol', 34],
    ['Spectinomycin', '50 mg/mL', 'water', 50], ['Tetracycline', '10 mg/mL', '70 % ethanol', 10], ['Gentamicin', '10 mg/mL', 'water', 10], ['Zeocin', '100 mg/mL', 'water', 25],
  ], 'selection plasmid'),
  t('gas-cylinders', 'Common gases', 'Molar mass, density at 25 °C/1 bar and hazards.', ['Gas', 'M (g/mol)', 'Density (g/L)', 'Hazard'], [
    ['H2', 2.016, 0.081, 'extremely flammable'], ['N2', 28.01, 1.13, 'asphyxiant'], ['O2', 32.00, 1.29, 'oxidiser'], ['Ar', 39.95, 1.61, 'asphyxiant'],
    ['CO2', 44.01, 1.78, 'asphyxiant'], ['CO', 28.01, 1.13, 'toxic, flammable'], ['NH3', 17.03, 0.69, 'toxic, corrosive'], ['C2H4', 28.05, 1.13, 'flammable'],
  ]),
]
