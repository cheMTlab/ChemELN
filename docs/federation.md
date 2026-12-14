# Publishing & the partner network

Both features are **off by default**: no data leaves the server until an administrator turns them on.

## Deposit an experiment on Zenodo

Set `CHEMTLAB_ALLOW_PUBLISHING=true` in `.env` and restart. The author of a **signed** experiment then sees *Deposit on Zenodo (DOI)* in the Record card.

1. Create a personal access token at zenodo.org → Applications, with the scope `deposit:write`. Add `deposit:actions` if you want to publish straight away.
2. Paste the token into the dialog. CheMTlab uses it for this upload only and **never stores it**.
3. CheMTlab uploads the experiment's RO-Crate under your name (and your ORCID, if your profile has one) with the licence CC-BY 4.0.
4. By default it creates a **draft**. Review the draft on Zenodo, then press *Publish* there to mint the DOI. Tick *Publish immediately* only when you are sure, because published records cannot be deleted.
5. A note with the link (and the DOI, if one was minted) is added to the experiment as an addendum.

Tick *Use the Zenodo sandbox* to try the whole process without creating a real record. To use another InvenioRDM server, set `CHEMTLAB_ZENODO_URL` and `CHEMTLAB_ZENODO_SANDBOX_URL`.

## Partner network: find chemicals at other institutions

Groups can share **which chemicals they have and how much**, so colleagues here and at partner institutions can ask to borrow a chemical instead of buying it. What a partner sees:

- **Shared:** compound name, CAS, InChIKey, institution, group, total available amount, and the group's contact email.
- **Never shared:** storage locations, barcodes, people, notebooks or anything else.

### Set-up (instance administrators)

1. Set `CHEMTLAB_ALLOW_FEDERATION=true` and restart.
2. Under *Lab Management → Partner network*, add the partner's name and address, for example `https://chemtlab.partner.edu`. CheMTlab shows a **token once**. Send that token to the partner's administrator over a safe channel.
3. The partner does the same on their server and sends you their token. Paste it as *Their token* for that partner.
4. The partner calls your server with your token (header `Authorization: Partner <token>`). Use the refresh button to issue a new token, or untick *Active* to cut a partner off.

### Set-up (group PIs)

Under *People & permissions → Groups*, switch on *Share this group's available stock with partner institutions* and enter a contact email for borrowing requests. Only containers that are *available* are counted.

### Searching

Anyone signed in can search under *Lab Management → Partner network*. Results come from your own institution and from every active partner; each partner has 6 seconds to answer. Click a contact email to ask for a chemical.
