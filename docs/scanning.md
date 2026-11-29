# Scanning & stock-taking

Open **Scan & stock-take**. On a phone, open the same address and choose "Add to Home Screen" to install CheMTlab as an app.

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
  4. Select **Apply corrections**. Misplaced containers are moved to this location, missing ones are marked "missing", and missing containers you found again become "available". Every change goes into each container's history.

The scan list is saved on the device. If the connection drops in a basement store room, nothing is lost: submit it when you are back online.

Camera access needs HTTPS (or `localhost`) and the browser's permission.
