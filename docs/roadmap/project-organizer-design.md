# Project Organizer: design and decisions

> **Status: implemented (phases 1–7, December 2026).** This is the design record: data model,
> API, permission matrix and the decisions taken. The user guide is
> [Project Organizer](../project-organizer.md).

The Project Organizer manages a research group's projects and tracks how far along each one
is. It ties projects to lab books, comp-chem jobs, characterisation and the inventory, and its
interface changes with the role of the person using it.

It ports the *logic* of Lab Organizer (a personal single-file app: `organizer.html`) into
CheMTlab. Storage, permissions, notifications and audit all use CheMTlab's own infrastructure.
Lab Organizer's GitHub-JSON storage is not carried over; its data can be imported once
(see [Import](#10-import-from-lab-organizer)).

---

## 1. Roles

### 1.1 What exists today
- **Per-group permission rank:** `Membership.role` ∈ `admin > pi > member > viewer`
  (`apps/orgs/models.py`). About 30 files check it through `has_group_role`,
  `writable_group_ids`, `visible_group_ids` and `group_ids_with_role`.
- **Instance capabilities:** `User.capabilities` (`apps/accounts/models.py`). Instance staff
  hold every capability except root.

### 1.2 New roles (approved)
`viewer`, `member` and the group `admin` are **removed**. `Membership.role` takes the new
values directly; there is no second axis.

| Role (`Membership.role`) | Research data of the group | Writes | Manages group members |
|---|---|---|---|
| `pi` | all | anything in the group | ✓ |
| `postdoc` | all (read) | projects they are a member of | ✗ |
| `phd` | all (read) | projects they are a member of | ✗ |
| `student` | own project(s) and own lab book only | own project, own tasks and lab book | ✗ |
| `technician` | none | inventory only (with the inventory-manager capability) | ✗ |
| `it` | none | nothing in research or inventory | ✓ (accounts and memberships only) |

- **Admin** is **not** a group role. Admin is instance staff (`is_staff`), meaning the
  developers. Admin has its own interface, visible only to staff, and sees and edits
  everything.
- **`it`** ("IT technician") is where existing group `admin` memberships go. It keeps the one
  thing a group admin could do that no other role covers (managing the group's people) and
  sees no research data. It may be removed later.
- **Lab manager** is an extra assignment on top of a PostDoc or PhD, not a role of its own. It
  uses a new `labs.LabManagerAssignment(user, lab_map)`, where `lab_map` is a `LabMap` of
  kind `lab`. The existing `lab_manager` capability keeps meaning "all labs". `labs/views.py`
  checks *capability OR assigned to this lab (or one of its ancestors)*.
- **The old rank helpers are replaced** by named predicates in `apps/orgs/permissions.py`, so
  no call site depends on an ordering of roles:

  | Old call | New call | Roles |
  |---|---|---|
  | `has_group_role(u, g, VIEWER)`, `visible_group_ids` | `can_read_research(u, g)`, `research_group_ids(u)` | pi, postdoc, phd, student (student narrowed per project) |
  | `has_group_role(u, g, MEMBER)`, `writable_group_ids` | `can_contribute(u, g)`, `contributor_group_ids(u)` | pi, postdoc, phd, student |
  | `has_group_role(u, g, PI)`, `group_ids_with_role(u, PI)` | `is_pi(u, g)`, `pi_group_ids(u)` | pi |
  | `has_group_role(u, g, ADMIN)` (grant admin, members) | `can_manage_members(u, g)` | pi, it |
  | inventory and orders visibility | `inventory_group_ids(u)` | every role except `it` |

  Staff passes every predicate, as today.

### 1.3 Permission matrix (enforced in the backend on every endpoint)

| Action | Admin | PI | PostDoc / PhD | Student | Technician | IT |
|---|---|---|---|---|---|---|
| See projects of the group | all, instance-wide | ✓ | ✓ (read-only) | own project(s) only | ✗ | ✗ |
| Create / archive project, assign members | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Edit project settings, weights, % override | ✓ | ✓ | ✗ | ✗ | ✗ | ✗ |
| Write ideas / tasks / compounds / SI in a project | ✓ | ✓ | if `ProjectMember` | own tasks, own ideas (proposals) | ✗ | ✗ |
| Assign work (task, idea addressed *to*) | anyone | anyone in group | Students of their projects (and themselves) | nobody (proposes upward) | ✗ | ✗ |
| Approve a student's procedure | ✓ | ✓ | if supervisor of that student | ✗ | ✗ | ✗ |
| Experiment linked to a project | ✓ | ✓ | own lab book + project member | own lab book + own project | ✗ | ✗ |
| Read experiments, campaigns, bio records | all | group | group | own project's + own lab book | ✗ | ✗ |
| Inventory (containers, booking) | ✓ | ✓ | ✓ | ✓ | ✓ (manage, with capability) | ✗ |
| Orders | ✓ | approve | request | request | request / receive | ✗ |
| Group members and accounts | ✓ | ✓ | ✗ | ✗ | ✗ | ✓ |

Signed experiments stay immutable. The Organizer only *links* to them (`project` can already
change after signing). Testing each role is done with demo accounts, which come later. There
is no "view as" switch.

### 1.4 Data migration of existing memberships

| Today | Becomes |
|---|---|
| `pi` | `pi` |
| `member` | `phd` (PIs correct PostDocs by hand) |
| `viewer` | `student` with no project, so they see nothing project-related until a PI assigns one |
| `admin` (group admin) | `it` |

- The migration is a data migration in `orgs` and has a reverse mapping (`pi→pi`,
  `postdoc/phd/student→member`, `technician→viewer`, `it→admin`), so it can be rolled back.
- `manage.py roles_report` lists every membership with its old and new role.
- **Warning:** a person who is group `admin` today and also does research loses research
  access when they become `it`. Check the list before deploying and set them to `pi` (or make
  them staff, if they are a developer).
- Existing projects become Organizer projects **without explicit members**. Their access
  derives from the group:
  - PI: write;
  - PostDoc/PhD: read;
  - Students: none until assigned.

  While a project has no `ProjectMember` rows, PostDocs/PhDs may still link their own
  experiments to it, as today, so nobody is blocked on day one.

### 1.5 Changes to existing checks (phase 1)
- Every call site of the old helpers (about 30 files) is moved to the predicates in §1.2.
  `Role.ADMIN`, `Role.MEMBER` and `Role.VIEWER` no longer exist, so a missed call site fails
  loudly instead of silently granting access.
- `eln.ProjectViewSet` create / destroy: PI only (today any member can create a project).
- `eln/permissions.py`:
  - `readable_experiment_ids` and `readable_notebook_filter` narrow for students:
    own lab book plus experiments of their projects;
  - `can_write_experiment` requires project membership when `project` is set (with the
    "no members yet" exception above).
- Research apps (eln, screening, bio, chemistry `studio_views` / `global_search`,
  instruments inbox) use `research_group_ids`. Inventory, locations and orders use
  `inventory_group_ids`.
- Frontend: `Role` and `hasRole()` in `components/context.ts` follow the same predicates.

---

## 2. Data model (new app `apps/projects`)

All models inherit `BaseModel` (UUID + timestamps). Models marked *(history)* use
`simple_history`.

**Project extension.** `eln.Project` is *extended*, not duplicated. A one-to-one
`ProjectProfile` is created lazily with `get_or_create`, so existing projects need no data
migration:
```
ProjectProfile(project 1:1 eln.Project, color, goal, deadline, lead → User,
               weights JSON {tasks:3, characterisation:2, literature:1, milestones:0, route:0},
               progress_override int|null, override_note, override_by, override_at,
               journal_profile → JournalProfile|null, manuscript_title)        (history)
ProjectMember(project, user, role_in_project: member|student,
              supervisor → User|null (PhD/PostDoc member of the same project))  (history)
```

**Ideas** (§3)
```
Idea(project, author, recipients M2M User, kind: synthesis|computational|characterisation|
     analysis|literature|other, text, smiles, molfile, reaction_smiles, dois JSON,
     priority 1–3|null, due|null, status: proposed|discussing|accepted|parked|rejected|
     in_progress|done|failed, status_reason, outcome, template → ExperimentTemplate|null,
     compute_kind|null, technique|null, decided_by, decided_at)               (history)
IdeaComment(idea, author, text)
```

**Tasks and Daily work** (§4)
```
ActivityKind(group|null, user|null, name, default_hours, keywords, is_passive,
             active_minutes (setup + work-up for passive kinds), position)
Task(project, title, assignee, assigned_by, kind → ActivityKind|null, hours|null,
     due|null, priority 1–3, must_today date|null, depends_on M2M self,
     idea|experiment|compute_job|characterisation_request|null (links),
     status: open|blocked|done|cancelled, done_at, notes)                      (history)
WorkProfile(user 1:1, day_hours default 8, start_time default 09:00)
FixedBlock(user|null, group|null, title, kind: meeting|seminar|other,
           start, end, recurrence rule|null)
DayPlan(user, date, made_at, items: DayPlanItem(task, start, end, pinned,
        lane: active|passive, overnight bool))
```

**Compounds and characterisation** (§5)
```
ProjectCompound(project, compound → chemistry.Compound, number "2a", sort_key,
                role: target|intermediate|scope_substrate|product|by_product,
                experiments M2M Experiment, components M2M ReactionComponent, notes)
CharacterisationRequest(project_compound, experiment|null, technique, assignee,
                        requested_by, status: open|in_progress|file_received|done|
                        cancelled, attachment → eln.Attachment|null, closed_at)
JournalProfile(name, publisher, rules JSON, source_url, checked_on, group|null)
```

**Progress and chemistry extras** (§6–7)
```
Milestone(project, title, due, done_at, weight)
ProgressSnapshot(project, date, percent, parts JSON, health JSON)
Paper(project|null, idea|null, doi, title, authors, journal, year,
      status: to_read|read|key, notes)
RouteNode(project, parent|null, smiles, molfile, label, status: to_try|tried|works|
          optimised|scaled, best_yield, experiments M2M)
ScopeEntry(project, project_compound|null, smiles, yield, ee, dr, status, task|idea link)
ExternalSample(project, project_compound, collaborator, purpose, sent_on, status,
               remind_on)
Collaborator(group, name, affiliation, role, email, status, last_contact, notes)
ProcedureApproval(experiment, approved_by, approved_at, note)
TrainingItem(group, title, kind: training|safety) / TrainingRecord(item, user, done_at,
             signed_off_by)
ProjectLogEntry(project, author, date, text)
```

**Why `ProcedureApproval` and not a new `ExperimentStatus.APPROVED`:** adding a status would
touch every status filter in eln, screening and the dashboard. An approval record plus one
check in `eln` ("a supervised student cannot move a `planned` experiment to `in_progress`
without an approval") does the same job with less risk.

**Why a draft and not a new `ComputeJob` status:** the Celery worker and auto-clean scan
`ComputeJob.status`. An accepted computational idea stores a *draft* (kind, SMILES, options)
on the task. **Launch** creates the real `ComputeJob` through the existing studio endpoint, so
the worker is never touched.

---

## 3. Ideas board: the pyramidal flow

- **Addressing:** anyone may *propose* to anyone above them or in their project. *Assigning*
  (the idea creates work for the recipient on acceptance) is allowed only downward, or to a
  supervised student. This is checked in `services.can_assign(author, recipient, project)`.
- **States:** `proposed → discussing → accepted | parked | rejected (reason)`, then
  `accepted → in_progress → done | failed (outcome)`. Rejected and failed ideas remain
  searchable ("negative results").
- **On acceptance:** `services.accept_idea()` runs in one transaction and creates objects
  according to the idea's kind:

| Kind | Creates | Linked both ways |
|---|---|---|
| synthesis | `Experiment(status=planned)` in the assignee's most recent active `Notebook` of the group, with project, reaction SMILES/RXN, notes, optional template. If the assignee has no active book: an error that asks the PI to open one. Then the existing `eln.safety.assess()` runs, and its warnings go on the idea. | `Task.experiment`, `Idea → task` |
| computational | A compute *draft* on the task (see above). Never auto-launched. | `Task.compute_job` once launched |
| characterisation | `CharacterisationRequest` (compound + experiment) | `Task.characterisation_request` |
| always | `Task` with hours from the `ActivityKind` (guessed from the text if no kind is set) | |

- **Sync back:** Django signals on `Experiment` (status → completed/failed), `ComputeJob`
  (done/failed) and `eln.Attachment` (a spectrum lands) update the task, then the idea.
  They also notify the idea's author through `apps.notifications.services`, the same channel
  as today, so emails and the digest follow each user's preferences.

---

## 4. Tasks and Daily work

### 4.1 Ported from Lab Organizer (`buildPlan`, `planScore`, `guessKind`)
These are ported exactly, and the unit tests pin the constants.
- **`planScore`:**
  - priority 1/2/3 → 30/15/6;
  - must-today +1000;
  - overdue +80 + 4·min(days, 14);
  - due today +70; due in d ≤ 14 days +45/(d+0.5);
  - age +0.4·min(days, 20);
  - project deadline in 0–21 days +12·(1−d/21).
- **Knapsack:** 0/1 over quarter-hours, capacity = day hours − hours already done today.
  Strict improvement, so earlier tasks win ties.
- **Order:** by `ActivityKind.position` (reactions first, desk work last), then score.
- **`guessKind`:**
  - the keyword at the earliest position wins;
  - keywords of ≤ 3 characters must be whole words; longer ones match as word prefixes;
  - fallback is "Other".

  The eight default kinds and their keyword lists come straight from Lab Organizer and are
  seeded per group.

### 4.2 Improvements (`apps/projects/planner.py`, pure Python, no ORM inside)
1. **Active vs passive time.** A passive kind (reaction, automatic column, drying, compute
   job) only consumes its `active_minutes` (setup + work-up). The passive run sits in a second
   lane alongside the active work.
2. **Fixed blocks.** Meetings and seminars are placed first. The knapsack capacity is the free
   active time left after them. Instrument bookings are out of scope for now.
3. **Dependencies.** A task whose `depends_on` is not done is not eligible. A dependent task
   planned the same day (for example a work-up after a reaction) is placed after its
   predecessor's passive run ends.
4. **End of day.** A passive task whose run would not finish within the day is offered as an
   **overnight start** in the last active slot.
5. **Roll-over, re-plan, pinning.**
   - Unfinished items roll to the next day.
   - **Re-plan** keeps done and pinned items and replans from *now*.
   - Pinned items are kept; removed items are excluded for that day.
6. **Reagent check.** For synthesis tasks linked to an experiment, each reactant or reagent row
   is matched to the group's containers (by the bottle linked, else by InChIKey) with enough
   amount left. Missing ones give a warning and a **Draft order** button (`orders.Order`,
   status `draft`). The check runs before planning; it never blocks.

**Scheduling:** knapsack selection first (by value), then a greedy list scheduler on a
15-minute grid that respects the fixed blocks, dependencies and lanes. If the scheduler cannot
place a selected task, the task is dropped and the next best one is tried.

---

## 5. Compounds, characterisation queue, journal checklists, SI

- **Compound register:**
  - Each `ProjectCompound` links a `chemistry.Compound` (RDKit) to the experiments and product
    rows that made it.
  - The paper number ("1", "2a"…) can be reordered by drag; `sort_key` keeps the order.
  - Search uses the existing RDKit substructure and formula search, restricted to the project.
- **Characterisation queue:**
  - One request per technique (¹H/¹³C/¹⁹F NMR, HRMS, IR, [α]D, chiral HPLC, X-ray, EA…).
  - When the instrument agent or a watched folder attaches a file to the experiment, a signal
    on `Attachment` matches the technique (Bruker/JCAMP nucleus read by
    `instruments/vendor.py`, else the file name or `Attachment.kind`).
  - An unambiguous match closes the request. An ambiguous one sets it to `file_received` for a
    one-click confirm, so we never close a request on a guess.
- **Journal checklists:**
  - Each `JournalProfile.rules` lists the data it requires: which techniques for new vs known
    compounds, an HRMS tolerance in ppm, an EA tolerance in %, spectra copies required.
  - The checker reuses the existing calculations (HRMS ppm error, EA deviation, ¹H/¹³C counts
    from the formula, technique without a linked file).
  - Seed profiles: JOC/Org. Lett. (ACS), Angew./Chem. Eur. J. (Wiley), OBC/Chem. Sci. (RSC),
    Nature Chem.
  - Each seed stores `source_url` and `checked_on`. The values are taken from each journal's
    current author guidelines **at implementation time** (phase 5), not from memory.
- **SI compiler.**
  - **Single source:** `siParagraph()` and its helpers move from
    `frontend/src/pages/eln/Characterisation.tsx` to `frontend/src/chem/si.ts`, with tests.
    `Characterisation.tsx` and `parts.tsx` re-import it.
  - **Backend:** `GET /api/organizer/projects/{id}/si-data/` assembles everything in number
    order: general information from experiments and group parameters, general procedures from
    experiments flagged as a GP, compound data, the spectra list, and the missing-data report.
    pytest covers the assembly and the completeness report.
  - **Frontend:** `si.ts` compiles the document and exports Markdown, LaTeX and DOCX. The
    spectra appendix renders each spectrum with the existing viewer into PNG.
  - **Export:**
    - No DOCX, Markdown or LaTeX export exists in the repo today. DOCX needs a new dependency.
      I propose the `docx` npm package (MIT, not a UI library). The alternative is
      `python-docx` on the server, which would mean a second implementation of
      `siParagraph` in Python.
    - Attachments that are PDFs are listed (and `\includepdf` in LaTeX), not embedded in DOCX.

---

## 6. Progress and health

- **Ported `progress()`:** a weighted mean of
  - tasks: hours done / total hours, weight 3;
  - characterisation complete: weight 2. "Complete" means the project's `JournalProfile` is
    satisfied; with no profile, Lab Organizer's core set (¹H, ¹³C, HRMS);
  - literature read (`read` or `key`): weight 1.

  A part with no items is dropped from both numerator and weights. If every part is empty the
  result is 0.
- **Added parts:** milestones (done / total, by weight) and synthetic route (fraction of
  `RouteNode`s that are `works` or better). Their default weight is 0, so existing behaviour
  matches Lab Organizer until a PI turns them on.
- **Override:** the PI can set a % with a note. Both the computed and the override values are
  shown.
- **Snapshots:** a Celery beat task `projects.snapshot_progress` runs daily and feeds the trend
  chart.
- **Health:** the first match wins, ported from Lab Organizer:
  1. Completed
  2. On hold
  3. Past deadline with open tasks
  4. N overdue
  5. No activity for ≥ 14 days
  6. Tight (hours left / day length > 0.6 × days to deadline)
  7. On track

  Extra signals are shown as badges: accepted ideas not started for > 14 days, and
  characterisation requests stalled for > 7 days.

---

## 7. Features for organic chemists (§6 of the brief)
These are included as proposals. Phase 6 builds those approved after this plan.

| Feature | Plan | Effort |
|---|---|---|
| Synthetic route tree | `RouteNode` tree drawn with Ketcher; status, best yield (max over linked experiments), counts toward % | M |
| Substrate scope grid | `ScopeEntry` grid; an empty cell → task/idea in one click; feeds the scope table and SI numbering | M |
| Screening link | Campaigns already have `project`; show the best run so far on the project page | S |
| External samples | `ExternalSample` + `Collaborator` (ports Lab Organizer's *people*), reminders in the daily digest | S |
| Student supervision | `ProcedureApproval`, training/safety checklist, automatic safety check on accepted synthesis ideas | M |
| Weekly report / group meeting | `GET …/report/?week=` → Markdown per person and project (done, failed, next, new compounds) | S |
| Literature | `Paper` with to-read/read/key. The DOI metadata lookup stays **off by default** (`ALLOW_EXTERNAL_LOOKUPS`) | S |
| Publication milestone | "ready for SI" % = 1 − missing items / required items from the journal checker | S |
| Lab Organizer import | see §10 | S |

---

## 8. API (DRF + drf-spectacular)

`/api/projects/` stays the existing `eln` endpoint for basic CRUD. Its create and delete
permissions are tightened to PI. Everything new lives under `/api/organizer/` to avoid route
clashes:

```
GET  /api/organizer/projects/                     list with %, health, my role in each
GET  /api/organizer/projects/{id}/                overview: profile, members, %, parts, health
PATCH /api/organizer/projects/{id}/profile/       PI: weights, override, journal profile…
     /api/organizer/members/                      CRUD (PI), ?project=
     /api/organizer/ideas/                        CRUD, ?project=&status=&mine=
POST /api/organizer/ideas/{id}/transition/        {to, reason|outcome} (accept runs §3)
     /api/organizer/ideas/{id}/comments/
     /api/organizer/tasks/                        CRUD, ?project=&assignee=&status=
     /api/organizer/kinds/                        activity kinds (group + personal)
GET/PUT /api/organizer/work-profile/              my day length and start time
     /api/organizer/blocks/                       fixed blocks
GET  /api/organizer/today/?date=                  my plan (builds it if missing)
POST /api/organizer/today/replan/                 {from: now}
POST /api/organizer/today/items/{task}/pin|unpin|remove
GET  /api/organizer/today/reagents/               reagent check + draft order payload
     /api/organizer/compounds/                    register, ?project=&q=&substructure=
POST /api/organizer/compounds/reorder/
     /api/organizer/char-requests/                queue, ?assignee=me&status=open
     /api/organizer/journal-profiles/
GET  /api/organizer/projects/{id}/checklist/      per compound: missing data
GET  /api/organizer/projects/{id}/si-data/
GET  /api/organizer/projects/{id}/progress-history/
     /api/organizer/milestones/ | papers/ | route/ | scope/ | samples/ | collaborators/
POST /api/organizer/approvals/                    supervisor approves a procedure
GET  /api/organizer/projects/{id}/report/?week=
```

The dashboard's existing `/api/dashboard/` gets a `today` block for the widget.

**Generated types for the whole site.**
- `npm run api:types` is changed to read a schema file written by
  `manage.py spectacular --file`, so it needs no running server.
- `src/api/schema.d.ts` is committed, and CI checks that it is up to date.
- The hand-written types in `api/modules.ts` and `api/types.ts` become aliases of the
  generated `components['schemas'][…]`, so existing imports keep working. Where the schema is
  too loose (a `SerializerMethodField` without a type), the serializer gets
  `@extend_schema_field`.
- This is done in phase 1 for the existing pages and kept for every new endpoint.

---

## 9. Frontend

Routes in `App.tsx` are lazy, like the others.

| Path | Page | Default for |
|---|---|---|
| `/projects` | Project list: cards with %, health, members; PI sees all, filter by status | PI (home redirect) |
| `/projects/:id` | Overview (% breakdown, trend, health, milestones) with tabs: Tasks, Ideas, Compounds, Characterisation, Route, Scope, Literature, Samples, Log, Members (PI) | |
| `/projects/ideas` | Ideas board across my projects (columns by state, "to me" / "from me") | |
| `/projects/today` | Daily work: timeline with active + passive lanes, fixed blocks, overnight hint, re-plan, pin | PostDoc/PhD/Student |
| `/projects/characterisation` | My characterisation queue | |
| `/projects/:id/si` | Checklist + SI preview + export | |

- **Layout.tsx:**
  - a new "Projects" section;
  - `Link` gets an optional `roles` filter;
  - for students the menu shrinks to: Daily work, My tasks, Lab book, Training;
  - technicians see no research sections;
  - the PI home opens the project overview, and lab book / Studio stay in the menu.
- **Dashboard:** a "Today" widget (next 3 plan items plus the current passive runs). It sits in
  the right column; on phones it goes first.
- **Mobile/PWA:**
  - `/projects/today` uses a single vertical timeline under 48em;
  - large tap targets for done/pin;
  - a shortcut in the PWA manifest;
  - a card on `PhoneHome`.
- **Components:** Mantine only, no new UI library.

---

## 10. Import from Lab Organizer

`manage.py import_lab_organizer data.json --group <id> --user <email> [--dry-run]`, plus an
upload page for PIs. It reads Lab Organizer's `data.json`, whose format is
`{app, version, collections:{…}}`:

| Lab Organizer | CheMTlab |
|---|---|
| projects (attivo/pausa/concluso) | `eln.Project` (active/on_hold/archived) + `ProjectProfile` (color, goal, deadline) |
| tasks (priority, focus, due, hours, kind, done/doneAt, elnRef) | `Task` (kind matched by name to `ActivityKind`) |
| ideas (nuova/valutare/promossa/scartata) | `Idea` (proposed/discussing/accepted/rejected) |
| compounds (code, names, smiles, data[]) | `Compound` (by InChIKey) + `ProjectCompound` (code → number); `data[]` → notes (technique: text) |
| papers (leggere/letto/chiave) | `Paper` (to_read/read/key) |
| people | `Collaborator` |
| log | `ProjectLogEntry` |
| settings.kinds, day, start | personal `ActivityKind`s, `WorkProfile` |
| fmlinks | `ProjectLogEntry` with the link (FindMolecule is not integrated) |

Files under `files/` are imported only when the user uploads them together with the JSON.
Nothing is fetched from GitHub.

---

## 11. Tests

**pytest:**
- models and migrations: role mapping and the narrowing guarantee;
- a permission matrix test parametrised over Admin, PI, PostDoc, PhD, Student, Lab manager
  and Technician for every Organizer endpoint, plus the changed eln checks;
- idea → object creation and the sync-back signals;
- the planner: the ported constants, passive tasks, fixed blocks, dependencies, overnight
  start, re-plan;
- `si-data` assembly and the checklist.

**vitest:** `chem/si.ts` (the existing `characterisation.test.ts` moves there), the
LaTeX/Markdown/DOCX builders, and timeline layout helpers.

Existing lint and tests (`uvx pre-commit run --all-files`, `pytest`, `npm run lint`,
`npm test`) stay green at the end of every phase.

---

## 12. Phases

1. Roles plus migration, lab manager per lab, technician, `ProjectMember`, `ProjectProfile`,
   tightened eln checks, base API, project list/detail with % and health.
2. Ideas board, transitions, comments, notifications.
3. Accept → experiment / compute draft / char request / task, and sync back.
4. Activity kinds, tasks, planner, Daily work UI (desktop and mobile), reagent check.
5. Compound register, characterisation queue, journal profiles (researched with sources),
   `si.ts` extraction, SI compiler and export.
6. Role-specific interfaces and the approved §7 features.
7. Lab Organizer import and user documentation (this page rewritten as a user guide, then
   `mkdocs.yml` and the README milestone row).

## 13. Decisions (approved 2026-12-10)
1. Group `admin` is removed. Existing group admins become `it` (IT technician). Admin means
   instance staff (the developers), with its own interface.
2. `viewer` and `member` are removed. Roles: pi, postdoc, phd, student, technician, it.
   Migration: member → phd, viewer → student.
3. Only PIs create projects.
4. There is no "view as" switch. Demo accounts for each role come later.
5. No instrument management or booking for now.
6. `ProcedureApproval` instead of a new experiment status.
7. Generated API types are used for the whole site.
8. Compute ideas become a draft on the task.
9. SI is compiled in the frontend from one `si.ts`; DOCX uses the `docx` npm package.
10. Every §7 feature is approved for phase 6.

## 14. Where the implementation differs from the plan
- **Plans of the day** are stored as one `DayPlan` per person and day, whose `items` is a JSON
  list, instead of a `DayPlanItem` table.
- **Instrument bookings** are not modelled; fixed blocks are meetings and seminars only.
- **HRMS tolerance**: besides `hrms_ppm`, profiles may give `hrms_mz` (absolute m/z units), because
  JOC and OBC state 0.003 m/z rather than ppm.
- **Characterisation warnings**: ¹H integrations and ¹³C signal counts against the formula are
  warnings and do not block "complete".
- **Imported ideas** keep their Lab Organizer state. An idea imported as accepted ("promossa")
  creates no experiment or task, because those already exist in Lab Organizer's task list.
- **Generated API types** are used by the Organizer and by `Role`; the older pages still use the
  hand-written types in `api/modules.ts`. Moving them needs the ~100 schema warnings of the
  existing views fixed first.
- **Progress** counts tasks by hours (done / all, cancelled excluded), characterisation on the
  compound register once it is filled (against the project's journal profile), literature,
  milestones by weight, and route steps that work.
- **Open ideas board (changed 2026-12-13)**: everyone who sees a project proposes ideas and
  comments; the PI and the PostDocs/PhDs working on the project approve them (before: whoever
  could give the work). Approving makes the task at once, for the proposer, the approver or
  someone the approver may give work to.
- **Screening** is a new idea kind and activity kind: an approved idea or a Screening task opens
  a campaign (`Task.campaign`), which carries the idea to in progress and done.
- **Calculations start at once** when the idea or task has a structure (before: a draft started
  by hand), so they appear in the Studio; without a structure they stay a draft.
- **Tasks made by hand** of kind Synthesis, Screening or Computation open their experiment,
  campaign or calculation too (`open_linked`, or `POST /tasks/{id}/open/` later).
- **Lab book → register**: products join the register when saved; an attached data file is
  linked to its product's characterisation (technique from the JCAMP-DX header, the Bruker
  `acqus`, or the file name; NMR frequency and solvent filled in), and data written for a
  technique close its open requests (`apps/projects/chardata.py`).
- **DOIs** fill in literature from Crossref when `CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS` is on (only
  the DOI is sent); off by default, as for PubChem.
- **Project sections (changed 2026-12-18)**: the Projects menu is Dashboard, Daily work and
  Ideas (the characterisation queue moved into each project's Compounds tab; Training left the
  menu). Route, Milestones & samples and the editable scope table left the interface: their
  tables stay in the database. Scope is now `ScopeSet` (several per project) on compounds, and
  the Scope tab only shows them; compounds can be drawn (`POST /organizer/compounds/`).
  Progress counts tasks and characterisation only. Projects have a time line (`closed_on`,
  `closed_percent`, `signed_at` on `ProjectProfile`; eln `Project.status` gains `completed`):
  a signed project is read-only for everyone (`eln.permissions.is_sealed`). Literature takes a
  DOI or a link (`Paper.important`, notes). Submission adds `SubmissionRound` and
  `SubmissionDocument`; the SI generator moved inside it.
