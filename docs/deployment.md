# Set-ups: from one person to a large company

Yes: one CheMTlab instance hosts many groups at once. Every record that belongs to a lab (notebooks, campaigns, bottles, plates, orders, messages) carries its **research group**, and people only see the groups they are members of. Groups sit in departments, departments in institutions, so a whole university fits in one instance.

Root (the organisation distributing CheMTlab) picks the **set-up profile** under *Instance & branding*. The profile switches features on or off; administrators then tune the details (order limits, backups, capabilities).

| Profile | Groups | Orders | Messages | Lab maps | Partner network | Witness on signed experiments |
|---|---|---|---|---|---|---|
| Single user | 1 | approved on submit | off | off | off | optional |
| One academic group | 1 | the PI approves | on | on | on | optional |
| University / institute | many, in departments | PI or approver per group | on | on | on | optional |
| Small company (≤ 10) | 1–3 teams | an approver | on | on | off | required |
| Medium company (≤ 50) | several teams | approver and budgets | on | on | off | required |
| Large company (> 50) | many teams | approver, budgets, central purchasing | on | on | off | required |

## What else to set for each one

**Single user** (a workstation, a PhD student's laptop)
- SQLite is fine; `scripts/dev-backend.ps1` runs everything on one machine.
- Backups: weekly, to a second disk or a synced folder.
- Watched instrument folders can be anywhere under your profile (`CHEMTLAB_WATCH_ROOTS` defaults to it).

**One academic group**
- One server or VM (Docker, see [install](install.md)), PostgreSQL.
- The PI is group admin; students are members; a technician can be the lab manager (lab maps, who works where) and the inventory manager.
- Automatic approval of small orders (e.g. up to 100 €) saves the PI clicks.

**University / institute**
- One instance run by central IT, with institutional sign-in (OIDC / SAML).
- Each group stays private; safety officers and the biosafety officer see the inventory and strains across groups; central purchasing places orders.
- The partner network lets groups share what chemicals they have (never locations or barcodes) with partner institutions.
- Lab managers draw buildings and labs; newcomers choose their lab and fume hood on first sign-in.
- Daily backups; restic to a NAS or object store.

**Small company**
- One team or a few, no partner network (IP stays in-house).
- A second signature (witness) on every signed experiment, for patents and audits.
- One approver for orders; backups daily.

**Medium and large companies**
- Teams as groups, departments as sites or business units.
- Cost centres with budgets on orders, central purchasing, safety officers, lab managers per site.
- SSO is expected; administrators manage users and capabilities, root only branding and the profile.
- Daily backups with a restore test (`./chemtlab backup --verify`), off-site copy.

## Who can do what at instance level
- **Administrators** (staff): users, capabilities, order limits, backups, announcements; they can read the Django admin.
- **Root** (the distributor): name, logo, colour, tagline, support email and set-up profile, plus a numbers-only overview of the instance (users, groups, experiment counts, disk, backups, assistant and program status). Root never sees names, structures or notebook text, and being an administrator does not make someone root.
- **Lab managers**: lab maps, places, who works where, reports of broken or running-low items.
