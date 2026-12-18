# People & permissions

Access works in two layers.

## 1. Role in each research group
Everyone in a group has one role: what they are in the lab. Each role decides what they can do.

| | PI | PostDoc | PhD | Student | Technician | IT technician |
|---|---|---|---|---|---|---|
| See the group's projects | all | all (read) | all (read) | only their own | | |
| Create projects, choose who works on them | ✓ | | | | | |
| Work in a project (link experiments, later ideas and tasks) | all | where assigned | where assigned | their own | | |
| Read lab books, experiments, campaigns | all (private books too) | all except private books | all except private books | their own, plus their projects' entries | | |
| Write experiments | anywhere in the group | own lab book | own lab book | own lab book | | |
| Bio records (plasmids, strains, plates) | ✓ | ✓ | ✓ | ✓ | | |
| Use the group's containers, request orders | ✓ | ✓ | ✓ | ✓ | ✓ | |
| Witness experiments | ✓ | ✓ | ✓ | | | |
| Approve orders, manage budgets | ✓ | | | | | |
| Manage the group's members | ✓ | | | | | ✓ (not PIs) |

- **Assignment to projects:**
  - The PI puts people on projects (**Projects → a project → People**).
  - A student can have a **supervisor**, who is a PhD or PostDoc of the same project.
  - While a project has nobody assigned, the group's PostDocs and PhDs can still file
    experiments under it.
- **Lab managers:**
  - A PhD or PostDoc can manage one physical lab (its maps, benches, fume hoods and the people
    in it) on top of their role.
  - Instance lab managers and user managers assign them, through the **lab-managers** API.
  - The *Lab manager* capability below still means "every lab".
- **Technicians** see no research data. They work with the inventory and orders. For shared
  locations and any group's containers, also give them the *Inventory manager* capability.
- **Instance administrators** (Django staff) are the developers. They are not a group role and
  see everything.
- **Upgrading from the old roles:**
  - group admin → IT technician;
  - PI → PI;
  - member → PhD;
  - viewer → Student (with no project).

  `python manage.py roles_report` lists who to check, for example PostDocs who are now PhDs, or
  former group admins who are really the PI.

## 2. Instance capabilities
Capabilities are granted per person by a user manager or an instance admin. They apply across all groups.

| Capability | Gives |
|---|---|
| User manager | Create, edit and deactivate accounts; manage any group's members |
| Central purchasing | See every order; place orders with suppliers and receive them |
| Order approver | Approve or reject any group's orders |
| Safety officer | See all inventory and safety reports |
| Inventory manager | Manage shared locations and any container |
| Biosafety officer | See every group's strains and plasmids |
| Lab manager | Draw the [lab maps](labs.md), place people at fume hoods and benches, handle reports; see every group's [backups](data-safety.md#group-backups-lab-management--backups) and change their schedule when the group's rules allow |
| Root (distributor) | Branding (name, logo, colour), set-up profile, announcements and a numbers-only overview; never the labs' records |

**Group backups**: a group's PI and IT technician see its backups under Lab Management → Backups. The PI sets the group's rules there: who may change the schedule and who may restore.

**Instance administrators** (Django staff) hold every capability except root (which must be given explicitly), can create sites and buildings, delete records, and open the Django admin.

Accounts are never deleted, because records keep their author. Deactivate an account instead. Users can sign in with a password plus optional TOTP, or through institutional SSO.
