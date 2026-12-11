# Scanning & stock-taking

Open **Scan & stock-take**. On a phone, open the same address and choose "Add to Home Screen" to install CheMTlab as an app.

## The phone app
CheMTlab on a phone is the same web address, installed from the browser (no app store). The installed app opens on **Phone home** (`/phone`):
- pick-up rounds sent from the computer, one tap to start (see [Pick-up round](eln.md)); each bottle is picked by scanning its label;
- *Find a chemical*: name, CAS, formula or code, with where each bottle is and a link to it on the lab map;
- big buttons for scanning a label, the lab map, stock-taking and messages;
- your open experiments, each with *Pick up*.

On phones the main pages sit on tabs along the bottom (Home, Scan, Find, Map, Menu); *Menu* opens every other page. Long-pressing the installed icon offers *Scan* and *Map* shortcuts on Android.

- **Find anything**: scan with the camera (QR, Code 128, DataMatrix, EAN) or with a USB scanner. CheMTlab opens whatever the code belongs to:
  - a chemical container (`CT…`);
  - a bio sample (`BCT…`);
  - a plate (`PCT…`);
  - a location label;
  - a notebook code (`AB-0042`).

  The search box in the top bar accepts the same codes.
- **Stock-take a location**:
  1. Choose a shelf, cabinet or room, optionally including its sub-locations.
  2. Scan everything you find there.
  3. Select **Compare**. CheMTlab shows which containers are *in place*, which are *misplaced* (recorded elsewhere), which are *missing* (expected but not scanned) and which codes are *unknown*.
  4. Select **Apply corrections**. Misplaced containers are moved to this location, missing ones are marked "missing", and missing containers you found again become "available". Every change goes into each container's history. *Apply* only works straight after *Compare*: scan more or change the place and you compare again first.

  Codes match whatever their letter case. Binned bottles (in the trash bin) are not expected anywhere. A misplaced bottle of a group you do not belong to is not moved: it is listed so you can tell its group (it is still marked "found again" if it was missing).

The scan list, the place and the *Include sub-locations* choice are saved on the device. If the connection drops in a basement store room, nothing is lost: submit it when you are back online.

Camera access needs HTTPS (or `localhost`) and the browser's permission.
