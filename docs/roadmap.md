# Roadmap

CheMTlab is an open-source (AGPL-3.0) lab notebook, chemical inventory and comp-chem studio that any institution can run on its own server. This page says what works today, what is being built, and what comes later. Dates are not promised. Order can change with feedback: open an issue or a discussion.

## Working today (first versions)
- **Inventory:** compounds with structure and similarity search, containers, locations and 3D lab maps, GHS hazards, labels, CSV/SDF import, reagent orders with approvals and budgets.
- **Phones:** installable web app with its own home and bottom tabs, barcode/QR scanning, stock-taking that works offline, pick-up rounds for an experiment's bottles (shortest walk on the lab maps, swipe picked / not found).
- **Lab notebook:** experiments with reaction drawing and stoichiometry linked to stock, attachments, signing and witnessing, personal lab books, cloning and series.
- **Screening & optimisation:** designs of experiments, HTE plates, models with extrapolation warnings, Bayesian optimisation, robot export; biology plates and dose-response.
- **Safety & alerts:** reaction safety check, storage conflicts, expiry and low-stock alerts, notifications and email digests, CMR exposure record.
- **Instruments:** drop-folder agent, automatic matching to experiments, spectrum viewer (JCAMP-DX, Bruker, mzML).
- **Comp-chem studio:** 3D structures, conformers, ORCA/Gaussian inputs, local xtb and CREST jobs. **Find a TS** runs the whole chain (scan, TS, both sides, profile), with 2D maps, checks for false TSs and next steps from intermediates. It is tested on 115 reactions; 103–105 pass.
- **Local AI assistant** (off by default, runs on your server) and **FAIR export:** RO-Crate, Zenodo DOIs, a partner network for sharing chemicals between institutions (opt-in).

## Now: getting ready for a first public release
- One-command install tested on Ubuntu and RHEL, with an upgrade path and backup/restore drills.
- PostgreSQL with the RDKit cartridge as the default production database.
- Institutional sign-in (SSO: OIDC/SAML, eduGAIN, Azure AD, Keycloak) and two-factor login.
- End-to-end tests of the main paths (add a compound, find it, use it in an experiment, sign it).
- Documentation for users, lab managers and IT.

## Next
- **Comp-chem:** DFT single points on xTB structures (ORCA) for publication-grade barriers, batch TS searches, a better E2/SN2 competition check, conformer-aware TS searches.
- **Notebook:** templates per group, PDF export with signatures, richer product registration (analysis linked to the sample).
- **Inventory:** supplier catalogues and price comparison, waste tracking, regulatory lists by country.
- **Structure editor:** Marvin JS as an option for institutions with a ChemAxon licence (Ketcher stays the default).
- **Repositories:** deposit to Chemotion Repository.

## Later
- App-store wrapped phone app (the web app keeps working without it).
- Closed-loop optimisation with robots and flow reactors.
- More instrument formats (HPLC/GC vendors, NMR processing).
- Hosted options run by institutions or communities for groups without IT support.

## How to help
- Try it and report what breaks or is missing: issues are welcome.
- Chemists: tell us which reactions the TS finder gets wrong, and which calculators or checks you need.
- Developers: see [CONTRIBUTING.md](https://github.com/cheMTlab/ChemELN/blob/main/CONTRIBUTING.md).
