# Data safety

## Where data lives
All data stays on the institution's own server: the database and file store run as Docker volumes there. CheMTlab has **no telemetry** and no central service. Desktop browsers keep only a login session. Phones (PWA) will keep a small encrypted offline cache, added in M2, which is wiped on logout.

## Nothing leaves without consent
Features that contact outside services are **off by default** and switched on per instance by an administrator:

| Setting | What it enables |
|---|---|
| `CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS` | Look up compound data in PubChem by CAS number, name or structure, and paper details in Crossref by DOI (only the DOI is sent) |

## Access control
- Email + password (minimum 10 characters, common passwords rejected), optional TOTP two-factor, or institutional SSO.
- Self sign-up is **closed** by default (`CHEMTLAB_OPEN_SIGNUP=false`). Users arrive via SSO or are created by an admin.
- Roles per research group: **admin › PI › member › viewer**. Users only see groups they belong to. Only group admins can grant the admin role.

## Backups
- Daily encrypted, deduplicated backups with [restic](https://restic.net) of the database and all files.
- Retention: 14 daily, 8 weekly, 12 monthly (configurable).
- The encryption password is shown once at install time. Keep it off the server.
- `./chemtlab backup --verify` checks repository integrity. Do a full restore test on a spare VM regularly.

### Backups from the web page
Administrators choose under **Settings → Backups** how often the lab books and the inventory are backed up (every day, week or month; **monthly** when nobody chooses) and how many backups are kept. Each backup is a zip in the `app/` subfolder of the backup folder (`CHEMTLAB_BACKUP_DIR`), next to the server backups: every lab book in the same format as *Export* (so it can be imported again) and the whole inventory with its history. *Back up now* makes one immediately; old ones can be downloaded from the list. This comes on top of the server backup above. On servers installed before December 2026, create that subfolder once and let the app write to it: `mkdir -p <backup folder>/app && sudo chown 1000:1000 <backup folder>/app`, then `docker compose up -d`.

### Group backups (Lab Management → Backups)
Each research group can have its own backup plan, set by its PI, its IT technician or a lab manager under **Lab Management → Backups**. Students and other members do not see the page.

- **What**: the group's lab books (every entry, in the same format as *Export*), optionally with their attached files, and the group's inventory (bottles, their history, compounds and places).
- **When**: daily, weekly, monthly or every few days, at a chosen time (server time zone).
- **Full or changes only**: a "changes only" backup leaves out attached files that the last full backup already holds; a full one is made every few backups (you choose how often).
- **How many to keep**: the newest few, or by age (newest per day, per week, per month). Never fewer than the minimum (see *Policies*). A backup that a kept "changes only" backup builds on is always kept too.
- **Where**: this server's backup folder (`<CHEMTLAB_BACKUP_DIR>/groups/`), or a network share the administrator allows. S3-compatible storage needs the `boto3` package, which is not installed by default; the page then shows it as unavailable.
- **Encryption**: optional, with a passphrase of at least 12 characters. The server keeps the passphrase (encrypted with its secret key) so scheduled backups and tests can run; a downloaded backup cannot be opened without it, so write it down somewhere safe.
- **Email**: to the PI, whoever started the run and whoever last changed the settings, when a backup or test fails (default), after every run, or never.
- **Restore test**: *Test the latest backup* opens a backup as a restore would, checks every file's checksum and reads every record back without saving anything. A scheduled test runs after a scheduled backup when the last passing test is older than the group's rule (30 days by default).
- **History**: every backup, test and restore with its status, size, how long it took and what it held.
- **Back up now** and **Restore…**: a restore needs the group's name typed in to confirm. It always makes a fresh backup first and stops if that fails. It never overwrites anything: lab books come back as copies marked "restored" with their own initials (AB becomes ABR, so entry codes never clash), and only inventory records that are gone are recreated.

**Policies** (the PI and administrators edit these; everyone with access reads them in plain words): who may change the schedule (only the PI, or the PI plus lab managers and IT), who may restore and download, the minimum number of backups always kept, how often a backup must be test-restored, where the data must stay, and notes on personal data (GDPR).

**Server settings** (in `.env`):
- `CHEMTLAB_GROUP_BACKUP_MIN_KEEP` (default 3): no group can keep fewer backups than this.
- `CHEMTLAB_BACKUP_SHARES`: folders on network shares that groups may back up to, separated by `;` (for example `/mnt/nas/chemistry;/mnt/nas/biology`). Groups can only choose folders inside these. In Docker, mount the share into the container at the same path.

**Running the schedule**: with Celery (the Docker install) the beat scheduler checks every 15 minutes, and the built-in development runner checks every 5 minutes. Without either, run the command `python manage.py group_backups` regularly; it starts every backup that is due. `--now "<group>"` backs up one group at once and `--test "<group>"` tests its latest backup.

- Linux or macOS (cron, every 15 minutes): `*/15 * * * * cd /path/to/chemtlab/backend && .venv/bin/python manage.py group_backups`
- Windows (Task Scheduler, every 15 minutes): `schtasks /create /sc minute /mo 15 /tn "CheMTlab group backups" /tr "C:\path\to\chemtlab\backend\.venv\Scripts\python.exe C:\path\to\chemtlab\backend\manage.py group_backups"`

## Audit trail
Every change to compounds, locations and containers is stored as a historical version with the user and time (django-simple-history). Containers also keep a readable activity log (created, moved, used, status changes). Non-admins cannot delete containers; they mark them "disposed", so nothing disappears silently.

## Signed notebook entries
Signed ELN experiments are immutable. Each signature and witness countersignature is appended to a SHA-256 hash chain. *Verify signatures* detects any later change to the content, and a broken chain shows if the ledger itself was altered. Attachments are stored with their SHA-256 checksum. Orders, plasmids, strains, samples, plates and campaigns also keep a full change history.
