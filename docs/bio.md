# Biology: registry, sequences, plates and assays

## Registry
- **Plasmids** (`pCT0001`…):
  - backbone, insert, promoter, origin, resistance, tags and copy number;
  - the sequence, with GC content and size calculated automatically;
  - features, shown on a circular or linear **plasmid map**;
  - the Addgene ID and the parent plasmid.

  **Import GenBank** reads the name, topology, features and sequence from a `.gb` file. Big records (BACs, whole genomes) open quickly: the map draws the 600 largest features and labels the 40 largest, the feature list shows 100 rows until you ask for all, and sequences over 20 kb stay folded until you open them. You can search by any sub-sequence on either strand, and export FASTA.
- **Strains & cell lines** (`ST…`, `CL…`): organism, genotype, plasmids carried, resistance, **biosafety level**, GMO flag, tissue, passage number, mycoplasma test date and source (e.g. ATCC).
- **Oligos** (`OL…`): sequence, purpose, target and modifications. The melting temperature (nearest-neighbour, SantaLucia 1998, with salt correction), GC content and reverse complement are calculated as you type.
- **Samples & stocks**: glycerol stocks, DNA preps, frozen cells, proteins, antibodies and more. Each has a barcode (`BCT…`), a place in the shared location tree with its box position, concentration and volume.

## Enzymes
Enzyme registry (`EZ…`) with **EC classification**: the 7 classes and their subclasses are assigned from the EC number, and the list can be browsed as an EC tree. Each enzyme records:
- source organism, UniProt ID and variant (mutations);
- form, activity and specific activity, concentration;
- cofactors, optimum pH and temperature;
- storage temperature, location and box position;
- expression plasmid and host strain.

There is a quick-pick list of common laboratory and biocatalysis enzymes.

## Plasmid tracking
Open a plasmid to see:
- **Lineage**: ancestors and every derivative, built from the "derived from" field.
- **History**: registered or derived, DNA preps, transformations into strains and sequence verification are logged automatically. Shipping, receiving and notes are logged by hand.
- **Stocks**: preps and glycerol stocks, with their freezer location and box position.
- **Strains and enzymes** made with it.

## Overview & freezer boxes
- The **Overview** tab shows counts and charts: vector types, resistance markers, EC classes, biosafety levels, samples by type and per freezer, plus recent plasmid activity.
- **Freezer boxes** draws a box as a grid (A1…I9). Each tube is coloured by type, and empty slots are easy to spot.

## Sequence bench
**Biology → Sequence bench** reads a sequence and tells you everything about it. Nothing is saved, so you can try anything. Paste a bare sequence, a FASTA record or a whole GenBank file, or open a file from disk. A plasmid or an oligo in the registry opens here with one click.

CheMTlab guesses whether it is DNA or protein (you can set it yourself).

**DNA**
- Length, GC, base counts, double-stranded mass, and the Tm of anything up to 60 bp (nearest-neighbour, SantaLucia).
- The sequence in numbered rows of 60, either strand, with cut positions marked; copy either strand.
- **Reading frames**: all six, with stops shown as `*`.
- **Open reading frames**: ATG to stop on both strands, longest first, with the mass and pI of the protein each one would make. Tick *circular* and ORFs that run across the join are found too.
- **Restriction sites**: 70 enzymes, with a common set of 26 as the default. Per enzyme: how often it cuts, where, and what ends it leaves (blunt, 5′ or 3′ overhang). Type IIS enzymes (BsaI, BbsI, BsmBI, SapI) are marked, since they cut outside their site. The ones that cut exactly once are called out — those open a plasmid — and so are the ones that do not cut at all, which are the ones free to use in cloning.
- **Virtual digest**: the fragments every cutter would give, drawn as bands the way they would run on an agarose gel.
- **Primers**: paste a forward and a reverse primer to see where they bind. Only the last 15 bases must match, so a 5′ tail (a restriction site or a Gibson overhang) is fine and is reported as a tail. You get each primer's length, GC and Tm, every binding site with its 3′ end, the Tm difference of the pair, and the product size. A primer that binds in more than one place, or a pair that cannot make a product, is flagged.

**Protein**
- Mass, pI and net charge at pH 7 (EMBOSS pKa values).
- ε₂₈₀ both reduced and with every cysteine pair oxidised (Pace: 5500 per Trp, 1490 per Tyr, 125 per cystine), and the A₂₈₀ of a 1 mg/mL solution — divide your reading by it to get mg/mL. A protein with no Trp or Tyr says so: A₂₈₀ cannot measure it.
- GRAVY (Kyte–Doolittle), acidic and basic counts, and the full amino-acid composition.

## Well plates
- Formats: 6, 12, 24, 48, 96, 384 or 1536 wells. A new plate can copy the layout of an earlier one.
- **Layout editor**:
  - select wells (click, or click a row letter or column number);
  - set the role (sample, positive or negative control, blank, standard), label, compound, concentration and curve group;
  - exclude outliers.
- **Serial dilution**: fill a row or column with a dilution series (start well, steps, top concentration, factor), with replicates.
- **Import readings** from the plate reader, either pasted or as a file:
  - grid exports (rows A…, one column per plate column);
  - long format (`well,value[,channel,time]`), for kinetics and growth curves.

## Results & QC
- **Heatmap** of the raw signal, or **% effect** (0 % = negative control, 100 % = positive control).
- **Z′ factor** and control statistics (mean, CV), with a plain verdict: excellent, usable, or not usable.
- **Hits**: sample wells at 50 % effect or more.
- **Dose-response**: a 4-parameter logistic fit for each curve group, giving IC50/EC50, Hill slope, top, bottom and R². An IC50 outside the tested concentration range is flagged as extrapolated.
- **Kinetics**: time courses per well, with the maximum specific growth rate.
- **Export CSV**: the layout and every reading in long format.

Biosafety officers (an instance capability) can see the strains and plasmids of every group.
