# Lab maps: what is where, who works where

**Lab maps** (in the *Lab* menu) shows buildings, floors and labs drawn to scale in metres, in 3D or as a flat plan.

## The 3D view
- A **building** shows its floors stacked as glass slabs, pulled apart so every room is visible. Floors stack by their **floor number** (0 ground, 1 first, -1 basement); maps with the same number (labs drawn straight inside a building) sit side by side. Hover a floor to lift it, click it to go in.
- A **floor or lab** stands up in isometric 3D: fume hoods with their sash, benches, flammables cabinets in safety yellow, acid cabinets in blue, fridges in white, instruments, safety equipment and doors. Rooms are glass blocks; double-click one to go inside.
- **Turn** the view left or right to look from another side. Click a cabinet to glide in on it and see what is inside.
- **Colour by**:
  - *As it looks*: real-life colours, with a pin on anything that needs checking.
  - *Hazard class*: each cabinet or room in the colour of its main storage class (UN transport-placard colours: red flammables, yellow oxidizers, blue water-reactives, violet acutely toxic…). Cabinets holding classes that should be kept apart (e.g. oxidizers with flammable liquids, water-reactives with corrosives, explosives with anything) turn red.
  - *How full*: bottles against the bottles a cabinet holds (set *Holds (bottles)* on a storage item); without a set size, compared with the fullest one in view.
  - *To check*: expired, peroxide test due (peroxide formers opened over 180 days ago), stored where their class is not allowed, missing, expiring within 30 days, running low.
- **Find a chemical on the map**: type a name, CAS number, formula or synonym. The places holding it light up with a beam (on every floor of a building), everything else fades, and the matches are listed as buttons that take you there.
- **Where is it?** On a bottle's page, *Show on map* walks you there: building, floor (the room lights up), lab and finally the cabinet, opened with its contents. The banner keeps the way (and the shelf inside the cabinet) while you look around; *Show me again* replays it.
- Clicking a cabinet shows its bottles (expired and matching ones first), the storage classes inside, what clashes and what needs doing. A room shows the totals of everything stored in its lab.
- On phones the page opens on the plan; 3D is one tap away. People who prefer less motion get no animations.

What a cabinet holds comes from the inventory location linked to its storage item (and everything below it, such as its shelves); a room counts its lab's own location and every storage item drawn in that lab. Only bottles you are allowed to see are counted.

## Drawing (lab managers)
People with the **Lab manager** permission (given under *People & permissions*; administrators have it too) draw the maps. A PhD or PostDoc can also be lab manager of a single lab: they manage that lab and the maps inside it.
- **New map**: a building, a floor or a lab, its size and optionally the matching place in the inventory's location tree.
- **Edit map** (this switches to the plan, where things are dragged), then add things with the buttons: fume hoods, benches, desks, gloveboxes, instruments, storage (cabinets, fridges, freezers), consumables, waste, safety equipment (showers, eyewash, extinguishers, first aid, spill kits), gas, doors and exits, and **rooms**.
- Drag to move, the blue corner to resize, *Turn 90°* to rotate; positions snap to 10 cm.
- A **room** on a building map opens that room's own map (double-click), so a site → building → floor → lab hierarchy is one click per level.
- Link an instrument item to the instrument in the inbox, and a storage item to its inventory location: that is what fills the 3D view with bottles, hazard colours and alerts. Set *Holds (bottles)* for the fill colours.
- Give floors a **floor number** so they stack in the right order.
- **Placing inventory places**: while editing, the *Inventory places* strip lists the rooms, cabinets, fridges and shelves inside the map's inventory location that are not drawn yet (a shelf inside a drawn cabinet is left out). Drag one onto the plan, or click it and then click the plan; any other place can be picked from the search box. Rooms become rooms (opening their own lab map if there is one), gloveboxes gloveboxes, everything else a storage block linked to that place. Set or change the map's own inventory location under *Edit map*.
- From **Locations**, *Place on a map* opens the lab map the place belongs to (the one whose inventory location holds it) in edit mode, with the place ready to drop.
- **Unlink** a drawn item from its inventory place in the item's panel (or from Locations): the drawing stays, and the place can be placed again. Places with no map keep working as before.
- Set how many people can work at a fume hood, bench or desk, and how often an item must be inspected (e.g. a yearly fume-hood airflow test, an eyewash every 6 months). Overdue inspections are shown in red.

## People
- **Newcomers** are asked, when they first sign in, to choose their lab and their fume hood, bench or desk (or "I don't work in a lab" for office and computational people). A full fume hood cannot be chosen.
- After that only a lab manager moves people: the *People* card under each lab lists who works there and lets the lab manager change their place, add people without a place or remove them.
- Everyone sees the initials of the people at each place, so finding someone (or knowing whose experiment is running in hood 3) is quick.

## Reports
Anyone can click an item and report it as **running low** (consumables, gas, solvents), **needs attention** or **out of order**, with a short note. The lab managers get a notification and see all open reports at the top of the page; they set the item back to OK, or log an inspection, when it is sorted.

## Ideas this enables
- Segregation audits: *Hazard class* shows at a glance which cabinets mix oxidizers with flammables.
- Clear-outs: *To check* on a building shows which labs have expired bottles or overdue peroxide tests.
- Induction tours: the safety items and exits of a lab at a glance.
- Fume-hood occupancy before a new student arrives.
- Instrument downtime visible where the instrument stands.
- A consumables round: everything reported as running low, by lab.

## Lab tools (lab managers)
**Lab tools → Manage lab tools** adds tools for everyone on the instance:
- **Calculators** with your own formulas. Inputs have names, units and defaults; results are formulas of the inputs and of earlier results. Allowed: `+ − * / ^`, `ln`, `log10`, `exp`, `sqrt`, `sin`, `cos`, `tan`, `abs`, `min`, `max`, `round(x, digits)`, and the constants `pi`, `e`, `R`, `NA`, `F`, `h`, `c`, `kB`, `T0`. The editor shows the result with the defaults as you type.
- **Tables** pasted from Excel (the first row holds the column names).
- **Links**: SOPs, booking pages, any page of CheMTlab.
- **Hide** built-in tools nobody in the lab needs.

Each person sees their most used tools first, with a "Your most used" row at the top. Usage counts stay in that person's own preferences.
