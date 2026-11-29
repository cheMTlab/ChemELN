/** Linearised plots with least-squares fit and derived quantities. */
import { O, R, type FitTool, type InputSpec } from './types'

const K = (t: number) => t + 273.15
const PLOT = 'Plots & fits'

function fit(id: string, name: string, description: string, opts: Omit<FitTool, 'kind' | 'id' | 'name' | 'description' | 'category'>): FitTool {
  return { kind: 'fit', id, category: PLOT, name, description, ...opts }
}
const P = (key: string, label: string, unit: string, def: number): InputSpec => ({ key, label, unit, default: def })

export const fitTools: FitTool[] = [
  fit('stern-volmer', 'Stern–Volmer quenching', 'I₀/I = 1 + K_SV[Q]; k_q = K_SV/τ₀. Enter [Q] and I (first row: [Q] = 0 gives I₀).', {
    xLabel: '[Q] (mM)', yLabel: 'Intensity I', xAxis: '[Q] (M)', yAxis: 'I₀/I',
    params: [P('i0', 'I₀ (0 = use first row)', '', 0), P('tau', 'τ₀', 'ns', 1100)],
    transform: (x, y, p) => [x / 1000, Number(p.i0) / y],
    results: (s, b, p) => [O('K_SV', s, 'M⁻¹', 4), O('k_q', s / (Number(p.tau) * 1e-9), 'M⁻¹·s⁻¹'), O('Intercept (ideal 1)', b, '', 3)],
    example: '0 1000\n2 820\n4 700\n6 605\n8 540\n10 480', keywords: 'photoredox luminescence quencher',
  }),
  fit('beer-calibration', 'Calibration curve (Beer–Lambert)', 'A vs concentration; slope = ε·l. Use the result to read unknowns.', {
    xLabel: 'Concentration (µM)', yLabel: 'Absorbance', xAxis: 'c (µM)', yAxis: 'A',
    params: [P('l', 'Path length', 'cm', 1), P('unknown', 'Unknown absorbance', '', 0.42)],
    transform: (x, y) => [x, y],
    results: (s, b, p) => [O('ε', (s * 1e6) / Number(p.l), 'M⁻¹·cm⁻¹', 0), O('Unknown concentration', (Number(p.unknown) - b) / s, 'µM', 3), O('Intercept', b, '', 4)],
    example: '0 0.002\n5 0.078\n10 0.152\n20 0.301\n40 0.598', keywords: 'UV standard curve',
  }),
  fit('arrhenius', 'Arrhenius plot', 'ln k vs 1/T: Eₐ = −slope·R, A = e^intercept.', {
    xLabel: 'T (°C)', yLabel: 'k', xAxis: '1/T (K⁻¹)', yAxis: 'ln k',
    transform: (x, y) => [1 / K(x), Math.log(y)],
    results: (s, b) => [O('Eₐ', (-s * R) / 1000, 'kJ/mol', 2), O('Eₐ', (-s * R) / 4184, 'kcal/mol', 2), O('A', Math.exp(b))],
    example: '25 0.0021\n35 0.0049\n45 0.011\n55 0.023\n65 0.045', keywords: 'activation energy kinetics',
  }),
  fit('eyring', 'Eyring plot', 'ln(k/T) vs 1/T: ΔH‡ = −slope·R; ΔS‡ = R·(intercept − ln(k_B/h)).', {
    xLabel: 'T (°C)', yLabel: 'k (s⁻¹)', xAxis: '1/T (K⁻¹)', yAxis: 'ln(k/T)',
    transform: (x, y) => [1 / K(x), Math.log(y / K(x))],
    results: (s, b) => { const dh = -s * R; const ds = R * (b - Math.log(1.380649e-23 / 6.62607015e-34)); return [O('ΔH‡', dh / 1000, 'kJ/mol', 2), O('ΔS‡', ds, 'J/(mol·K)', 1), O('ΔG‡ (298 K)', (dh - 298.15 * ds) / 1000, 'kJ/mol', 2)] },
    example: '25 0.0021\n35 0.0049\n45 0.011\n55 0.023\n65 0.045', keywords: 'activation enthalpy entropy',
  }),
  fit('vant-hoff', "van 't Hoff plot", 'ln K vs 1/T: ΔH° = −slope·R, ΔS° = intercept·R.', {
    xLabel: 'T (°C)', yLabel: 'K', xAxis: '1/T (K⁻¹)', yAxis: 'ln K',
    transform: (x, y) => [1 / K(x), Math.log(y)],
    results: (s, b) => [O('ΔH°', (-s * R) / 1000, 'kJ/mol', 2), O('ΔS°', b * R, 'J/(mol·K)', 1)],
    example: '10 120\n20 85\n30 62\n40 46\n50 35', keywords: 'equilibrium binding',
  }),
  fit('first-order', 'First-order kinetics', 'ln c vs t: k = −slope, t½ = ln2/k.', {
    xLabel: 't (min)', yLabel: 'c (or signal)', xAxis: 't (min)', yAxis: 'ln c',
    transform: (x, y) => [x, Math.log(y)],
    results: (s) => [O('k', -s, 'min⁻¹', 5), O('Half-life', Math.log(2) / -s, 'min', 3)],
    example: '0 1.0\n10 0.74\n20 0.55\n30 0.41\n40 0.30\n60 0.17', keywords: 'pseudo first order decay',
  }),
  fit('second-order', 'Second-order kinetics', '1/c vs t: k = slope.', {
    xLabel: 't (s)', yLabel: 'c (M)', xAxis: 't (s)', yAxis: '1/c (M⁻¹)',
    transform: (x, y) => [x, 1 / y],
    results: (s, b) => [O('k', s, 'M⁻¹·s⁻¹', 5), O('[A]₀ (fit)', 1 / b, 'M', 4)],
    example: '0 0.1\n100 0.067\n200 0.05\n400 0.033\n800 0.02', keywords: 'bimolecular',
  }),
  fit('zero-order', 'Zero-order kinetics', 'c vs t: k = −slope.', {
    xLabel: 't (min)', yLabel: 'c (mM)', xAxis: 't (min)', yAxis: 'c (mM)',
    transform: (x, y) => [x, y],
    results: (s, b) => [O('k', -s, 'mM/min', 5), O('Time to completion', b / -s, 'min', 2)],
    example: '0 10\n10 8.1\n20 6.0\n30 4.1\n40 2.0', keywords: 'photochemical constant rate',
  }),
  fit('lineweaver', 'Lineweaver–Burk', '1/v vs 1/[S]: Vmax = 1/intercept, Km = slope·Vmax.', {
    xLabel: '[S] (µM)', yLabel: 'v', xAxis: '1/[S] (µM⁻¹)', yAxis: '1/v',
    transform: (x, y) => [1 / x, 1 / y],
    results: (s, b) => [O('Vmax', 1 / b, '', 4), O('Km', s / b, 'µM', 3)],
    example: '5 18\n10 30\n25 48\n50 62\n100 72\n200 78', keywords: 'enzyme kinetics double reciprocal',
  }),
  fit('hanes', 'Hanes–Woolf', '[S]/v vs [S]: Vmax = 1/slope, Km = intercept·Vmax (less error-prone).', {
    xLabel: '[S] (µM)', yLabel: 'v', xAxis: '[S] (µM)', yAxis: '[S]/v',
    transform: (x, y) => [x, x / y],
    results: (s, b) => [O('Vmax', 1 / s, '', 4), O('Km', b / s, 'µM', 3)],
    example: '5 18\n10 30\n25 48\n50 62\n100 72\n200 78', keywords: 'enzyme kinetics',
  }),
  fit('eadie', 'Eadie–Hofstee', 'v vs v/[S]: Km = −slope, Vmax = intercept.', {
    xLabel: '[S] (µM)', yLabel: 'v', xAxis: 'v/[S]', yAxis: 'v',
    transform: (x, y) => [y / x, y],
    results: (s, b) => [O('Vmax', b, '', 4), O('Km', -s, 'µM', 3)],
    example: '5 18\n10 30\n25 48\n50 62\n100 72\n200 78', keywords: 'enzyme kinetics',
  }),
  fit('hammett', 'Hammett plot', 'log(k/k₀) vs σ: reaction constant ρ = slope.', {
    xLabel: 'σ', yLabel: 'k (relative or absolute)', xAxis: 'σ', yAxis: 'log(k/k₀)',
    params: [P('k0', 'k₀ (H; 0 = first row)', '', 0)],
    transform: (x, y, p) => [x, Math.log10(y / Number(p.k0))],
    results: (s, b) => [O('ρ', s, '', 3), O('Intercept', b, '', 3), O('Interpretation', s > 0 ? 'Negative charge builds up (EWG accelerate)' : 'Positive charge builds up (EDG accelerate)')],
    example: '0 1.0\n-0.27 0.42\n-0.17 0.58\n0.23 1.9\n0.78 8.5', keywords: 'linear free energy substituent',
  }),
  fit('benesi', 'Benesi–Hildebrand (1:1 binding)', '1/ΔA vs 1/[G]: Ka = intercept/slope.', {
    xLabel: '[Guest] (mM)', yLabel: 'ΔA (or ΔF)', xAxis: '1/[G] (M⁻¹)', yAxis: '1/ΔA',
    transform: (x, y) => [1 / (x / 1000), 1 / y],
    results: (s, b) => [O('Ka', b / s, 'M⁻¹', 4), O('ΔG binding (25 °C)', (-R * 298.15 * Math.log(b / s)) / 1000, 'kJ/mol', 2)],
    example: '0.5 0.052\n1 0.091\n2 0.144\n4 0.204\n8 0.259', keywords: 'host guest association titration',
  }),
  fit('standard-addition', 'Standard addition', 'Signal vs added concentration: unknown = intercept/slope.', {
    xLabel: 'Added (µM)', yLabel: 'Signal', xAxis: 'Added (µM)', yAxis: 'Signal',
    params: [P('df', 'Dilution factor of sample', '×', 1)],
    transform: (x, y) => [x, y],
    results: (s, b, p) => [O('Unknown concentration', (b / s) * Number(p.df), 'µM', 4)],
    example: '0 0.21\n5 0.40\n10 0.61\n15 0.80', keywords: 'matrix effect ICP',
  }),
  fit('linear', 'Linear regression (any data)', 'Least-squares line y = a·x + b with R².', {
    xLabel: 'x', yLabel: 'y', xAxis: 'x', yAxis: 'y',
    transform: (x, y) => [x, y],
    results: (s, b) => [O('Slope a', s), O('Intercept b', b)],
    example: '1 2.1\n2 3.9\n3 6.2\n4 7.8\n5 10.1', keywords: 'fit trendline',
  }),
  fit('tafel', 'Tafel plot', 'η vs log|j|: Tafel slope (mV/decade) and exchange current density.', {
    xLabel: 'j (mA/cm²)', yLabel: 'Overpotential η (mV)', xAxis: 'log₁₀ j', yAxis: 'η (mV)',
    transform: (x, y) => [Math.log10(Math.abs(x)), y],
    results: (s, b) => [O('Tafel slope', s, 'mV/dec', 1), O('j₀', 10 ** (-b / s), 'mA/cm²')],
    example: '0.1 210\n0.3 250\n1 292\n3 335\n10 378', keywords: 'electrocatalysis HER OER',
  }),
  fit('job-linear', 'Determining reaction order (log–log)', 'log(rate) vs log(conc): order = slope.', {
    xLabel: '[A] (M)', yLabel: 'Initial rate', xAxis: 'log [A]', yAxis: 'log rate',
    transform: (x, y) => [Math.log10(x), Math.log10(y)],
    results: (s, b) => [O('Order in A', s, '', 2), O('log k_obs', b, '', 3)],
    example: '0.05 1.2e-5\n0.1 2.5e-5\n0.2 4.9e-5\n0.4 1.0e-4', keywords: 'initial rates method',
  }),
]

export function linearFit(pts: [number, number][]) {
  const nn = pts.length
  const sx = pts.reduce((s, p) => s + p[0], 0)
  const sy = pts.reduce((s, p) => s + p[1], 0)
  const sxx = pts.reduce((s, p) => s + p[0] * p[0], 0)
  const sxy = pts.reduce((s, p) => s + p[0] * p[1], 0)
  const slope = (nn * sxy - sx * sy) / (nn * sxx - sx * sx)
  const intercept = (sy - slope * sx) / nn
  const mean = sy / nn
  const ssTot = pts.reduce((s, p) => s + (p[1] - mean) ** 2, 0)
  const ssRes = pts.reduce((s, p) => s + (p[1] - (slope * p[0] + intercept)) ** 2, 0)
  return { slope, intercept, r2: ssTot ? 1 - ssRes / ssTot : 1 }
}
