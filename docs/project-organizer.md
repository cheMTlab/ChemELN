# Project Organizer

The Project Organizer follows a group's research projects: who works on what, what to do
today, which compounds still need data, and how far along each project is, as a percentage.
It is built on the lab books, the comp-chem studio, the instruments and the inventory, so the
data are entered once.

It comes from **Lab Organizer**, a personal app; here it is shared by the group and follows
each person's role. The design and the decisions behind it are in
[Project Organizer: design](roadmap/project-organizer-design.md).

## Who sees what

| | PI | PostDoc / PhD | Student | Technician | IT technician |
|---|---|---|---|---|---|
| Projects of the group | all, and changes them | all (read) | only theirs | | |
| Propose and discuss ideas | ✓ | ✓ (every project they see) | in their projects | | |
| Approve ideas | ✓ | where the PI assigned them | | | |
| Write in a project (tasks, compounds…) | ✓ | where the PI assigned them | their tasks | | |
| Give work to | anyone on the project | themselves and the students of their projects | nobody (they propose) | | |
| First page | overview of every open project | their day, projects, ideas, characterisation queue | their day, tasks, training | inventory | people |

The PI assigns people to a project under **Projects → a project → People**. A student can have a
**supervisor** there, a PhD or PostDoc of the same project, who gives them work and approves
their procedures. See also [People & permissions](permissions.md).

## Projects and progress
The **Projects** menu has three pages, for everyone: **Dashboard** (the projects with their
percentage and health), **Daily work** and **Ideas**. A project page has tabs:
- Overview
- Tasks
- Compounds
- Scope
- Literature
- Submission
- People
- Ideas

**The percentage** is a weighted mean, as in Lab Organizer:
- tasks, in hours done of all hours (weight 3);
- compounds complete for the journal (weight 2).

A part with nothing in it does not count. The PI can also set the percentage by hand, with a
note: the computed value stays visible next to it.

**Health** is the first of these that applies:
- Completed or On hold;
- Past deadline;
- *N* overdue;
- No activity for 14 days or more;
- Tight (the hours left will not fit before the deadline);
- On track.

Badges also warn about accepted ideas never started and characterisation requests waiting for
more than a week.

**Timeline** (on the Overview):
- **Started**: the day the project was created; it does not change.
- **Deadline**: of the whole project, set by the PI.
- **Close the project**: the PI (or an administrator) closes it, with the end date and the
  percentage reached at that moment. A closed project stays editable, and can be reopened.
- **Sign and archive**: then nothing in the project changes any more (tasks, ideas, compounds,
  literature, submission, people), not even for the PI. Only an administrator can remove the
  signature.

The **Overview** also has:
- the trend of the percentage, with one point a day;
- the screening campaigns of the project, with the best condition found so far;
- **Weekly report**: per person, what was done, what failed and what comes next, plus the new
  compounds. It is ready to copy into the group-meeting slides.

## Ideas
The **Ideas** tab and the **Ideas** page are a board with three columns:
- new and under discussion;
- accepted and in progress;
- done, failed, parked or rejected.

The board is open: **everyone who sees the project proposes ideas there and reads all of
them**, and can join the discussion.

An idea has:
- a kind: synthesis, screening, computational, characterisation, analysis, literature or other;
- a text;
- optionally a structure (drawn or SMILES), DOIs, a priority and a due date.

**Who approves.** The PI, and the PostDocs and PhDs who work on the project, approve an idea,
park it, or turn it down (with a reason). Students propose. An idea proposed to the project
without naming anyone is announced to the people who approve ideas there.
- **Approving makes it a task at once.** The approver chooses who does it: the person who
  proposed it, themselves, or someone they may give work to.
- You can also hand an idea down as work, only to someone you may give work to; that person
  can then accept it.
- Rejected and failed ideas stay on the board, with their reason or outcome.
- The first comment on a new idea opens the discussion.
- The people involved are notified at each step.

**When an idea is approved**, CheMTlab creates what it stands for:
- **synthesis**: a *draft* experiment in the lab book of whoever does it, with the structure,
  the references and the template if one was chosen. The safety check runs on it.
- **screening**: a screening campaign being designed, for whoever does it, from the reaction
  chosen in the idea.
- **computational**: a calculation in the Studio of whoever does it. With a structure it starts
  at once; without one it waits on the task as a draft.
- **characterisation**: a request in the characterisation queue.
- **always**: a task, with the usual duration of its kind.

The idea then follows what it created. It goes to in progress when the experiment, campaign or
calculation starts. It goes to done or failed, with its result (yield, runs, energy, file), when
that ends.

The experiment page and the campaign page show the project task they belong to, with a link back
to the task or the idea.

## Tasks and Daily work
Tasks are added in the project's **Tasks** tab.
- The kind is guessed from the title, as Lab Organizer did ("Column of crude 3" →
  purification), and gives the usual duration. Kinds and durations are under
  **Daily work → ⚙**: the PI sets the group's, and anyone can add their own.
- A task can wait for others: **After**.
- **A Synthesis, Screening or Computation task opens its own object**, as an approved idea does:
  a draft experiment in the lab book, a screening campaign, or a calculation in the Studio,
  from the **Structure** given with the task. Untick the box to add only the task; the task
  then offers to open it later.
- ★ marks a task that must be done today.

**Daily work** plans your day from the tasks of all your projects:
- **Priority** comes from Lab Organizer: priority, due date, the ★, how long the task has been
  waiting, and the project's deadline.
- **Filling the day**: the plan takes the most important tasks that fit into your hours.
  Reactions come first, so they run while you work; desk work comes last.
- **Hands-on time only**: a reaction, a calculation or a drying takes only its hands-on time. A
  16 h reaction is not a 16 h task.
- **Meetings and seminars** are left free. Add yours under ⚙; the PI adds the group's.
- **Waiting tasks**: a task that waits for another comes after it, for example a work-up after
  its reaction.
- **Overnight**: a reaction that cannot finish today is suggested at the end of the day.
- **Re-plan** plans the rest of the day from now. A **pinned** task stays where it is; ✕ takes a
  task out of today. Unfinished tasks come back the next day.
- **Reagents**: for a synthesis, *reagents* tells you what is in stock. Something missing can
  become a **draft order**, which you complete and submit on the Orders page.

Daily work is on the phone too: from Home, or with the PWA's *Daily work* shortcut.

## Compounds, scope, characterisation and the SI
**Compounds** is the project's register, shown as boxes with the structure:
- Each product of the project's experiments joins it as soon as it is saved in the lab book, once
  per structure. **Add products from experiments** catches up on products saved before.
- **Draw a compound** adds one that does not come from an experiment (a target, a starting
  material, a ligand…).
- Numbers are given automatically (the next free one) and stay editable (1, 2a…).
  **Renumber** numbers them 1, 2, 3… in the order shown.
- Each compound has a **role** (target, starting material, intermediate, substrate, product,
  by-product, catalyst / ligand, reagent, other) and can be in one or more **scopes**.
  **Scopes…** creates and renames them (aryl bromides, heteroarenes, late-stage…).
- Say whether each compound is new or known.
- Filter by name or number, role, scope, complete or missing data, new or known, substructure.
- Clicking a box opens the compound: everything is edited there, and **Request data** asks for
  measurements.
- Below the boxes are the project's open characterisation requests.

**Scope** only shows the compounds marked for each scope, scope by scope, with yield and ee.

**The checklist** follows the project's journal, chosen by the PI in the SI generator. The built-in
profiles were read from each journal's author guidelines (the date is shown):
- *J. Org. Chem.* and *Org. Lett.*
- *Angewandte* and *Chem. Eur. J.*
- *Org. Biomol. Chem.* and *Chem. Sci.*
- *Nature Chemistry*

Journals change their rules, so check before submitting. For each compound the checklist shows:
- what is missing (¹H, ¹³C, HRMS or elemental analysis, melting point for solids, rotation and
  ee for enantioenriched compounds…);
- whether HRMS is within the tolerance (in ppm or m/z) and elemental analysis within ±0.4%;
- spectra without a linked file;
- warnings when the ¹H integrations or ¹³C signals do not match the formula.

**From the lab book to the register.** The register reads the characterisation of each product
in the lab book, so data are typed once. Attaching a data file to an experiment does more:
- CheMTlab recognises the technique: from the file itself for NMR (a JCAMP-DX file or a zipped
  Bruker folder), otherwise from the file name (`AB-12_13C.jdx`, `…_HRMS.pdf`).
- It links the file to the product's characterisation, with the spectrometer frequency and the
  solvent of an NMR spectrum.
- The product is the only one of the experiment. With several products, it is the one an open
  request points at, or the one whose compound number is in the file name.
- It never overwrites a file or a value already chosen, and never touches a signed experiment.

**Request data** asks for techniques on a compound. Each request becomes a task for whoever
measures it and appears in the project's list of requests. A request closes itself when:
- a matching file is attached (from the instrument agent or by hand);
- or the data for that technique are written in the product's characterisation.

When a file name is not clear, the request waits for **Confirm file**.

## Submission
**Submission** has two parts:
- **Submission & revisions**: the submission, then the first, second… round of revision. Each
  has its journal, date and decision, and its documents: main text, Supporting Information, cover
  letter, reviewers' comments, response to reviewers, others. Everyone who sees the project
  downloads them; the people who work on it upload them.
- **SI generator**, below.

The **SI generator** compiles the Supporting Information:
- general information (your text, plus the NMR frequencies and solvents taken from the data);
- general procedures (GP A, GP B…: each written from one experiment and chosen per compound);
- every compound in number order, in the same journal style as the experiment page;
- the copies of the spectra.

It exports to **Word** (with the spectra drawn from their data files), **LaTeX** and
**Markdown**. Before exporting, it lists what is still missing.

## Literature and people
- **Literature**: paste a DOI or a link to the paper; nothing else is typed. When the
  administrator has turned on external lookups (`CHEMTLAB_ALLOW_EXTERNAL_LOOKUPS`), title,
  authors, journal and year are filled in: from Crossref for a DOI (also the one inside a
  publisher's link, Nature and RSC links included), otherwise from the citation tags of the
  paper's page. Only the DOI or the link is sent, never to private or local addresses. Mark a
  paper as **important** with the star, and write what it is relevant for in its note.
- **People**: everyone on the project, with their role and supervisor. Everyone sees it; only the
  PI (and administrators) change it.
- **Supervised students**: a student with a supervisor cannot start a draft experiment until
  the supervisor (or the PI) approves the procedure. Supervisors see *Procedures to approve*
  on their Home.


## Coming from Lab Organizer
Download Lab Organizer's `data.json` from its private GitHub repository, then:
- **a PI**: import it for anyone in the group;
- **anyone else**: import it into projects that already exist (the PI creates projects).

```
python manage.py import_lab_organizer data.json --group "Synthesis Lab" --user you@uni.edu --dry-run
```

There is also an API, `POST /api/organizer/import-lab-organizer/`, which takes the file, the
group, the person and `dry_run`.

**What comes across:**
- projects, with their colour, goal and deadline;
- tasks, with hours, due date, priority, ★ and done date;
- ideas, in their state;
- compounds, with their code and data (as notes; link them to the product rows to use them in
  the SI);
- papers;
- collaborators;
- the log and links;
- your working day and activity kinds.

**What does not:** files (spectra and structure pictures are not in `data.json`), and the saved
plans of past days.

**Running it again** adds nothing twice. `--dry-run` only reports.

## For administrators
- **Moving to the new roles**: `python manage.py roles_report` lists who to check after the
  upgrade, for example former group admins (now IT technicians) and PostDocs who were moved to
  PhD.
- **Daily snapshots**: the Celery beat task `projects.snapshot_progress` takes them for the
  trend chart. Without Celery, run it from cron.
- **Time zone**: set the institution's time zone (`TIME_ZONE`). *Re-plan from now* and the date
  of "today" use it.
