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
- reversed axes (ppm, cm⁻¹), log axes, twin y axes, offset spectra and a residuals panel;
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

## Using it
- **Bring files in**: drop files or whole folders on the page (a Bruker experiment folder, a folder of decays), or use **Files**, **Folder** or **From CheMTlab** (an experiment's attachments, or the instrument inbox). Up to 400 files and 80 MB per file at a time. A file that cannot be read says why, with what to export instead.
- **Check what was recognised**: every series is listed with its kind (absorbance, emission, NMR, decay…) and the reason, for example "the column is called “IRF”" or "the file says so (JCAMP-DX)". Change the kind, the name, the axis labels and units, or the colour. **Columns…** picks the x column and the y columns of a table by hand. Untick a series to hide it.
- **Pick a view**: the first files dropped choose one (a decay → Lifetime decay; absorption with emission → Absorption + emission); change it any time.

## Views
- **Overlay**: any number of spectra, traces or chromatograms, overlaid or offset by a step. The x axis runs high → low on its own for ppm and IR wavenumbers (or as you set it), with an optional log y axis and x range. Options:
  - **peak labels** above a threshold (% of the tallest peak);
  - **chromatogram peak areas**: retention time, height, area, area % and width at half height, each peak integrated above a straight baseline between its ends;
  - **NMR integrals**: type the regions (e.g. `7.4-7.1, 3.9-3.5`); the first one counts as the number of H you give, and the others follow.
- **Absorption + emission**: absorption on the left axis; emission, excitation (dashed) and phosphorescence on the right, normalised. The table gives both maxima, the Stokes shift in nm and cm⁻¹, and the crossing of the normalised spectra with the E₀,₀ estimate. The absorption maximum is the lowest-energy band below the emission (the longest-wavelength band at least 15 % of the tallest), not a stronger UV band; set a range to choose another.
- **CD / VCD + absorption**: CD (mdeg or Δε) with the absorption on a second axis, or the g-factor g = Δε/ε = θ/(32980·A) along the spectrum, with its largest value.
- **Lifetime decay**: log counts with the IRF; 1-, 2- or 3-exponential **reconvolution** fit (the IRF, background-subtracted and normalised, convolved with the decay; its shift is fitted) or **tail** fit (after the maximum, plus a skip). Gives τᵢ with errors, amplitudes, intensity fractions, amplitude- and intensity-weighted average τ, background, χ²ᵣ, and the weighted residuals under the plot. The IRF is the series recognised as one (a column called IRF, prompt or lamp), or the one you pick.
- **Stern–Volmer**: from a series of [Q] against I₀/I, I or τ (the lowest [Q] is the reference), or from **emission spectra**, one per quencher concentration, whose integrated intensities are compared. Gives K_SV and, with τ₀, kq = K_SV/τ₀ (with a note when kq is above the diffusion limit, a sign of static quenching).
- **Michaelis–Menten**: non-linear fit of v against [S]: Km, Vmax, and kcat and kcat/Km from the enzyme concentration. The Lineweaver–Burk plot can be shown, to look at only: its line is drawn from the non-linear fit, and its own Km and Vmax are listed for comparison.
- **Kinetics**: first-order (y∞ + (y₀ − y∞)e^(−kt)) or second-order (equal concentrations) fit of a trace: k, half-life.
- **Eyring** and **Arrhenius**: k against T (in K or °C): ΔH‡, ΔS‡, ΔG‡ at 298.15 K; Ea, A.
- **Binding isotherm (1:1)**: the exact quadratic for a host at [H]₀ titrated with a guest: Ka (log Ka with its error), Kd and the limiting change, with a note when Ka·[H]₀ is too high or too low for Ka to be defined.
- **Calibration line**: slope and intercept with errors, R², LOD (3.3 s/slope) and LOQ (10 s/slope); unknown signals are read back as concentrations.
- **Relative quantum yield**: absorbance and integrated emission per solution, for the sample and a reference of known Φ, with the refractive indices: Φ = Φ_ref · (Grad/Grad_ref) · (n²/n_ref²). The integrals of the emission spectra shown are listed, to copy in.

The fit views (Stern–Volmer, Michaelis–Menten, kinetics, Eyring, Arrhenius, isotherm, calibration) take their points from a series: a file or an Excel sheet with x and y columns.

## Processing
Each series has its own list of steps, applied in order, each removable, and an undo for the last:
- normalise: to the maximum, to the area, at an x value, or to 0–1;
- baseline: a constant (the mean of a region) or a straight line through two regions;
- smoothing: Savitzky–Golay or moving average;
- crop to a range; first or second derivative; scale and offset y;
- reference x (an NMR peak set to its ppm, e.g. TMS at 0); scale x (channels to time);
- convert x between nm, cm⁻¹ and eV, with the Jacobian (× λ²) for emission;
- %T → absorbance and back; CD mdeg → Δε; absorbance → ε (from the concentration and path length).

**Mean** and **A − B** make new series from the shown ones, on the first one's x axis (the others interpolated); the originals stay.

## Output
- **Style**: title, axis titles, figure size (pixels), font (Arial, Times, Calibri) and size, line width, legend position, box or axes only, grid, ticks inside, and hiding the y values for arbitrary units.
- **Colours**: your palette (see below), viridis or cividis, or a colour set by hand per series; line styles and markers.
- **Export**: SVG (editable, exactly what is on screen), PNG at 300 or 600 dpi, PDF (one page holding the figure as a 300 dpi picture, not as vectors: use the SVG for vector graphics), the processed data as CSV (an x,y pair of columns per series, with names and units), and the results as CSV (value, standard error, unit).
- **Templates**: the view, its settings, the style, the axis titles and the processing steps per kind of data are saved under a name (never the data). Applying one to new files sets the view and gives each series the steps saved for its kind.
- **Attach to experiment**: pick an experiment; the PNG, the SVG, the data CSV and the results CSV (those you tick) become its attachments. A signed or locked experiment, or one you cannot write to, refuses them and says so.

## Not yet
- Raw Bruker `fid` and `ser` (Fourier transform and phasing), 2D NMR, nmrium files: use the processed `1r`.
- Binary vendor files (Agilent `.ch`/`.d`, Shimadzu `.lcd`, PicoQuant `.ptu`/`.phu`, Becker & Hickl `.sdt`) and old `.xls`: export them as text or `.xlsx`.
- Vector PDF (the PDF holds a picture; the SVG is the vector figure).
- Global (linked) fits across several decays, and typing a table of points straight into a fit view (put them in a CSV or an Excel sheet).

## Colours, for colour-blind readers too
Plot's colours come from your **palette**, the one you pick with the section colours under **Account settings → Section colours**. The same palette colours the whole site: the sections, every chart (Plot, the Studio's energy profiles, scan and rotation curves, spectra, 2D scan maps, the bonds highlighted in Find a TS), status badges, and every badge, alert or button that means success, warning or danger.
- **Colour-blind safe and high contrast**:
  - **Okabe–Ito**, **Tol bright** and **Tol muted**: safe for all the common types;
  - **Red–green safe**: for deuteranopia and protanopia, with blue, orange and magenta instead of green and red;
  - **Blue–yellow safe**: for tritanopia, with reds, teals and greys;
  - **High contrast**: black and greys, always with line styles and markers, also for print.

  For each one the tests simulate the colour vision it is made for and check that the first five chart colours, and success, warning and danger, stay apart, and that the section colours carry white text.
- **Statuses** have an icon as well as a colour (a pencil for a draft, a progress ring, a tick, a cross, a warning sign…), so they read without colour.
- In Plot's **Style** panel, **Palette** uses your palette's colours in turn; **Viridis** and **cividis** run from dark to light instead, for series in order (a titration, a temperature series). A 2D map uses viridis (cividis with Red–green safe, greys with High contrast).
- **Line styles and markers** (a switch in Plot's Style panel and under Account settings): each series also gets its own line pattern (solid, dashed, dotted, dash-dot…) and marker (circle, square, triangle, diamond…), in the figure and its legend.
