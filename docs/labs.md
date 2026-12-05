# Lab maps: what is where, who works where

**Lab maps** (in the *Lab* menu) shows buildings, floors and labs drawn to scale in metres.

## Drawing (lab managers)
People with the **Lab manager** permission (given under *People & permissions*; administrators have it too) draw the maps:
- **New map**: a building, a floor or a lab, its size and optionally the matching place in the inventory's location tree.
- **Edit map**, then add things with the buttons: fume hoods, benches, desks, gloveboxes, instruments, storage (cabinets, fridges, freezers), consumables, waste, safety equipment (showers, eyewash, extinguishers, first aid, spill kits), gas, doors and exits, and **rooms**.
- Drag to move, the blue corner to resize, *Turn 90°* to rotate; positions snap to 10 cm.
- A **room** on a building map opens that room's own map (double-click), so a site → building → floor → lab hierarchy is one click per level.
- Link an instrument item to the instrument in the inbox, and a storage item to its inventory location (its bottles are one click away).
- Set how many people can work at a fume hood, bench or desk, and how often an item must be inspected (e.g. a yearly fume-hood airflow test, an eyewash every 6 months). Overdue inspections are shown in red.

## People
- **Newcomers** are asked, when they first sign in, to choose their lab and their fume hood, bench or desk (or "I don't work in a lab" for office and computational people). A full fume hood cannot be chosen.
- After that only a lab manager moves people: the *People* card under each lab lists who works there and lets the lab manager change their place, add people without a place or remove them.
- Everyone sees the initials of the people at each place, so finding someone (or knowing whose experiment is running in hood 3) is quick.

## Reports
Anyone can click an item and report it as **running low** (consumables, gas, solvents), **needs attention** or **out of order**, with a short note. The lab managers get a notification and see all open reports at the top of the page; they set the item back to OK, or log an inspection, when it is sorted.

## Ideas this enables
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
