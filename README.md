# CheMTlab

**An open-source electronic lab notebook (ELN) with an interactive chemical inventory, built to be installed by any institution, anywhere.**

CheMTlab is in early development. Working today: inventory with structure search, ELN with stoichiometry and signing, reagent orders, reaction screening & optimization, and a biology module (plasmids, strains, well plates, dose-response).

## Why
Chemistry groups need to know what they have, where it is, how dangerous it is, and what they did with it. Existing tools are either closed source or hard to install and maintain. CheMTlab aims to be:

- **Open**: AGPL-3.0. Free to use, study, modify, and host.
- **Easy to install**: one server, one command (`install.sh`), Docker under the hood.
- **Safe for your data**: everything lives on *your* institution's server. You get encrypted backups, a full audit trail, signed notebook entries, and institutional single sign-on (SSO).
- **Useful**: inventory with structure search and ordering, ELN with reaction stoichiometry linked to stock, reaction optimization campaigns, a biology registry with well-plate assays, fine-grained permissions; later barcode scanning from phones, instrument data capture and FAIR export.

## How it is deployed
```
            ┌──────────── Institution server / VM (run by university IT) ───────────┐
 Browser ──►│ Caddy (HTTPS) ─► Django API ─► PostgreSQL + RDKit   (all data here)    │
 Phone PWA ─►│              └─► React app   └─► File store, Redis/Celery worker      │
 Instrument ►│                                                                        │
  agent     └──────────────────────────── encrypted backups ─► NAS / S3 you own ────┘
```
- **Computers:** nothing to install. Open `https://chemtlab.<your-institution>` in a browser.
- **Phones/tablets:** open the same URL and choose "Add to Home Screen" (a PWA). Barcode scanning uses the camera.
- **Data:** stored only on the institution's server. It is never sent to a central service. External lookups (e.g. PubChem) and AI features are off until an admin turns them on.

## Roadmap
What comes next, in plain words: [docs/roadmap.md](docs/roadmap.md). Done so far:

| Milestone | Scope |
|---|---|
| M0 Foundations ✓ | Repo, Docker stack, accounts, institutions/groups/roles, API, CI |
| M1 Inventory core ✓ | Compounds (RDKit), containers, locations, PubChem autofill, GHS, structure search, labels, import, **reagent orders** with approvals and budgets |
| M2 Mobile PWA ✓ (first version) | Camera barcode/QR scanning, universal lookup, stock-taking with reconciliation, scans kept offline on the device |
| M3 ELN ✓ (first version) | Projects, experiments, reaction drawing, stoichiometry linked to inventory, product registration, attachments, hash-chained signing/witnessing |
| M4 Screening & optimization ✓ (phases a–c, first version) | Campaigns, designs (factorial, LHS…), HTE well maps, two-layer models, suggestions with extrapolation warnings, **Bayesian optimisation** (GP + expected improvement), **robot export** (worklist CSV, Opentrons protocol); **bio screening**: plasmids, strains, oligos, plates, Z′, IC50 |
| M5 Smart assist ✓ | Reaction safety check (GHS, structure alerts, conditions, PPE), storage conflicts, inventory alerts, in-app **notifications**, email alerts and a daily digest |
| M6 Instruments ✓ (first version) | `chemtlab-agent` drop-folder uploader with tokens, auto-matching by notebook code, inbox, JCAMP-DX/CSV/**Bruker**/**mzML** spectrum viewer |
| Project Organizer ✓ (first version) | Projects with progress % and health, roles PI/PostDoc/PhD/Student, ideas board (work down, proposals up) that opens experiments, calculations and characterisation requests, tasks and a **Daily work** planner (passive reactions, meetings, dependencies, overnight runs), compound register with journal checklists, **SI compiler** (Word/LaTeX/Markdown), synthetic route, scope table, import from Lab Organizer |
| Lab books ✓ | Personal lab books per researcher with one-step student onboarding, clone (as-is, with changes, series), screening launched from an entry with runs back as entries, automatic variable-relationship analysis |
| Comp-chem studio ✓ | ChemDraw/SMILES/molfile/InChI → identifiers, 3D (ETKDG/MMFF), rotational barriers, ORCA & Gaussian inputs, local xtb (single point, opt, frequencies, dihedral scan) and CREST jobs |
| Lab tools ✓ | 160+ calculators, linearised plots (Stern–Volmer, Arrhenius, Eyring, Lineweaver–Burk…) and reference tables |
| Local AI ✓ | Offline assistant (Ollama/llama.cpp) with permission-aware tools over notebooks, inventory, orders and screens |
| M7 Federation & FAIR ✓ (first version) | RO-Crate export, **Zenodo** deposit with DOI (opt-in), **partner network** for cross-institution chemical sharing with per-partner tokens (opt-in); next: Chemotion repository |

## Structure editor
The default is **Ketcher** (Apache-2.0). Institutions that hold a ChemAxon licence can switch to **Marvin JS** (the editor Reaxys uses) by setting `STRUCTURE_EDITOR=marvinjs` and supplying the licensed files. CheMTlab cannot ship Marvin JS itself because it is proprietary.

## Quick start (development)
Requirements: Docker (Desktop on Windows/macOS), Node 22, [uv](https://docs.astral.sh/uv/).

```bash
cp .env.example .env
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
# API:       http://localhost:8000/api/health
# API docs:  http://localhost:8000/api/docs
# Frontend:  http://localhost:5173
docker compose exec backend python manage.py createsuperuser
```

## Production install
See [docs/install.md](docs/install.md).

## License
CheMTlab is licensed under the GNU Affero General Public License v3.0 or later (`AGPL-3.0-or-later`). See [LICENSE](LICENSE).
