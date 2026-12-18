# Plot: spectra, traces and fits from instrument files

**Chemistry → Plot** turns the files a chemist or biologist gets from instruments into figures and numbers. You drop in or pick many files at once. Each file is read and recognised: which format it is, and what kind of data it holds. The data is then plotted in the view that suits it, and you can process it, fit it and export it.

## Design

**Where it runs.** Reading, recognition, processing and fitting all run in the browser, in TypeScript. Files are never uploaded just to be plotted, so large NMR or decay files stay fast and private. The server only keeps saved plot templates, and it stores a plot when you attach it to an experiment (as an ordinary ELN attachment).

**Three layers, each a plain function that can be tested on its own:**
1. **Import** (`plot/formats/`): bytes → *tables* of numbers with their headers, units and metadata. The format is detected from the content, not only from the file extension.
2. **Recognition** (`plot/recognise.ts`): a table → *series* (x, y, units, kind). It uses, in this order: what the format says (JCAMP `##DATA TYPE`, Bruker parameters), the column headers and units, words in the file's metadata, and finally the range and shape of the data. Every guess comes with a reason, and you can change the kind and the columns by hand.
3. **Views and analyses** (`plot/views.ts`, `plot/fit.ts`, `plot/process.ts`): series → a figure, and fit results with their uncertainties.

**Series, not files.** One file can hold several series (a Cary export with ten samples, a FLS map, a CD file with HT and absorbance). One series can come from a column of an Excel sheet. All views work on the selected series.

**Processing is a list of steps.** Each series keeps its raw data plus an ordered list of steps (normalise, baseline, smooth, convert units, crop, derivative…). The steps are shown and can be removed or undone one by one. Averaging and subtraction make new series, and the originals are kept. A template saves the view, the style and the steps, so they can be applied to new files.

**Units.** x and y carry units. Converting nm ↔ cm⁻¹ ↔ eV moves the points onto the new axis. For emission (an intensity per unit wavelength), the Jacobian correction (I·λ²) is applied when the axis changes to energy, as it should be.

**Fits.** A Levenberg–Marquardt least-squares solver is used for every non-linear model. It gives parameters with standard errors (from the covariance), the reduced χ² and the residuals. Linear models (Stern–Volmer, Eyring, Arrhenius, calibration) use weighted linear regression. Lifetimes are fitted to Poisson-weighted counts. The tail fit uses the decay after its maximum, and the reconvolution fit convolves the model with the measured IRF and fits the IRF shift too.

**Drawing.** The plots are drawn as SVG by Plot itself, not by a chart library. This gives:
- reversed axes (ppm, cm⁻¹), log axes, twin y axes, and stacked or offset spectra;
- fonts, sizes and colour palettes for publication;
- export of exactly what is on screen.

Long series (64k-point NMR) are reduced to their minimum and maximum per screen pixel when drawn, so peaks are never lost. The exports keep the full data.

## What it reads
| Format | Recognised by |
|---|---|
| CSV, TSV, TXT, DAT, ASC with any delimiter (comma, semicolon, tab, spaces), decimal comma, header and metadata rows | the most common delimiter that gives a numeric block, and the rows above that block |
| Agilent Cary UV-Vis CSV (paired columns, sample names in the first row) | the `Wavelength (nm)` pairs |
| Shimadzu UV-Vis / RF text (`Wavelength nm.`), PerkinElmer ASCII (`#DATA`) | header words |
| Horiba / Edinburgh FLS and Fluoracle exports (`Labels`, `Type`, `Excitation`/`Emission` rows; decays with `Time(ns)`) | the label block |
| Jasco CD text (`XUNITS`, `YUNITS CD[mdeg]`, `XYDATA`, columns CD/HT/Abs) | the `XYDATA` keyword |
| JCAMP-DX 4.24 / 5 (AFFN and compressed ASDF: SQZ, DIF, DUP), including NMR in Hz with the observe frequency | `##JCAMP` |
| Bruker NMR processed data: `1r` with `procs` (single files or a dropped `pdata/1` folder) | the binary `1r` and the `procs` parameters |
| TCSPC decays: Edinburgh/PicoQuant/Becker & Hickl text exports (time or channel, counts; IRF as its own file or column) | counts that rise and decay, time units |
| Agilent / Shimadzu / Waters HPLC and GC traces exported as text (time in min, mAU/mV) | time + detector units |
| Excel `.xlsx` (every sheet; the first numeric block of each) | the zip signature |

Not read (yet): raw Bruker `fid` (it would need Fourier transform and phasing; use the processed `1r`), nmrium `.nmrium` files, binary vendor formats (Agilent `.ch`/`.d`, Shimadzu `.lcd`, PicoQuant `.ptu`/`.phu`, Becker & Hickl `.sdt`) and old `.xls`. Export these as text from the instrument software.

## Views
- **Overlay**: any spectra together, overlaid, stacked (each in its own band) or offset by a fixed step.
- **Absorption and emission**: absorption on the left axis, emission on the right, both normalised. The Stokes shift (between the two maxima, in nm and cm⁻¹) and the crossing point (an estimate of E₀₀) are shown.
- **Excitation** and **phosphorescence**: emission-type views, with the excitation wavelength or delay, where the file gives it.
- **NMR**: ppm axis reversed. Includes referencing (set a peak to a given ppm), peak picking (with a threshold), integration regions (normalised to one region you set to a number of H), and stacked spectra.
- **IR / Raman**: wavenumber axis reversed. %T and absorbance convert into each other (A = −log₁₀ T).
- **Chromatogram**: time in min. Peaks are found with retention time, height, area, area % and width at half height.
- **CD (ECD, VCD)**: mdeg to Δε (from the concentration and path length), and the g-factor Δε/ε when an absorption series of the same sample is there.
- **Lifetime decay**: log y axis, with the IRF. Mono-, bi- or tri-exponential tail fit or reconvolution fit. Gives τᵢ, amplitudes, fractional intensities, the average lifetime, χ²ᵣ and the weighted residuals.
- **Stern–Volmer**: I₀/I or τ₀/τ against [Q]. Gives K_SV and k_q = K_SV/τ₀. Both are plotted together to tell static from dynamic quenching.
- **Michaelis–Menten**: non-linear fit (Km, Vmax, and kcat from [E]). Lineweaver–Burk is drawn for display only.
- **Kinetics**: first-order and second-order fits of a trace (k, t½). **Eyring** and **Arrhenius** plots from rate constants at several temperatures (ΔH‡, ΔS‡, ΔG‡ at 298 K; Ea, A).
- **Binding isotherm**: 1:1 binding (exact quadratic) from a titration. Gives Ka, Kd and the limiting signal change.
- **Calibration**: a linear fit with R², and LOD and LOQ (3.3σ/slope and 10σ/slope). An unknown can be read back.
- **Relative quantum yield**: integrated emission against absorbance for a sample and a reference (gradient method), with the refractive indices: Φ = Φ_ref · (Grad/Grad_ref) · (n²/n_ref²).

The tabular views (Stern–Volmer, Michaelis–Menten, Eyring, Arrhenius, isotherm, calibration, quantum yield) take their points from a file or from a small table you type or paste. Some points can be computed from spectra: I at a wavelength, the integrated emission, or the absorbance at the excitation wavelength.

## Processing
Each step is listed with the series and can be removed or undone:
- normalise: to the maximum, to the area, at a wavelength, or to 0–1;
- baseline: a constant (the mean of a region) or linear (between two regions);
- smoothing: Savitzky–Golay or moving average;
- unit conversion: nm ↔ cm⁻¹ ↔ eV, with the Jacobian for emission;
- %T ↔ absorbance; mdeg ↔ Δε;
- crop to a range, first or second derivative, and scale or shift.

Average and subtract make new series, interpolating onto a common axis.

## Output
- **Style**: axis titles with units (Unicode: cm⁻¹, Δε, τ, λ), font and size, line width, a colour palette (colour-blind safe by default, also grey and others), legend position, and the figure size in mm.
- **Export**: PNG (at 300 or 600 dpi), SVG, PDF (the figure as an image), the processed data as CSV (one x,y pair per series), and the fit parameters as CSV.
- **Templates**: save the view, the style and the steps under a name, and apply them to new files.
- **Attach to an experiment**: the figure (PNG and SVG), the data (CSV) and the fits (CSV) become attachments of an ELN experiment you choose.
