# Instruments & spectra

## Connecting an instrument
1. Go to **Instrument inbox → Add**. Name the instrument and choose its type and group. Shared facility instruments are added by administrators.
2. Copy the **token**. It is shown once, and only its SHA-256 hash is stored on the server.
3. On the instrument PC (Windows, macOS or Linux, with Python 3.9 or later and no extra packages), run:

   ```
   python chemtlab-agent.py --server https://chemtlab.example.edu --token ct_… --folder "D:\NMR\export"
   ```

   The agent is at `tools/chemtlab-agent.py`. It uploads each file once the file has stopped changing, and remembers what it has sent. The server also skips duplicates by checksum.

## Where files go
- If a file name contains a **notebook code**, for example `AB-0042_1H.jdx`, the file is attached to that experiment. The experiment must not be signed and must belong to the instrument's group.
- Every other file waits in the **inbox**, where anyone in the group can attach it to an experiment or ignore it.
- Use **New token** to revoke a lost token. The old token stops working immediately.

## Spectrum viewer
Supported formats:

- **JCAMP-DX** (`.jdx`, `.dx`): AFFN and compressed ASDF (SQZ/DIF/DUP).
- **Two-column CSV/XY**.
- **Bruker NMR**: zip the experiment folder (for example `10/`, containing `acqus` and `pdata/1/1r`) after processing in TopSpin. Nucleus, solvent and frequency are read automatically.
- **mzML** (LC-MS, from ProteoWizard msConvert or the vendor's exporter): shows the total ion chromatogram plus the mass spectrum at its maximum, with the base peak. zlib compression and 32- or 64-bit data are supported.

JCAMP-DX files open in an interactive viewer. Both AFFN and compressed ASDF data (SQZ/DIF/DUP) are supported, and so are two-column CSV files. NMR and IR spectra are plotted with the x axis reversed. Large spectra are reduced to about 2,000 points with min/max decimation, so peaks stay visible.
