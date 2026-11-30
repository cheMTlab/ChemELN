# Notifications & reminders

The bell in the top bar collects everything that needs you:

| Event | Who is told |
|---|---|
| An order is submitted | People with the *order approver* capability in the group |
| An order is approved, rejected, ordered or received | The person who requested it |
| An experiment is signed | The group's PIs (a witness is needed) |
| An experiment is witnessed | Its author |
| A structure-studio calculation (xtb/CREST) finishes or fails | The person who started it |
| Daily digest | Anyone with the digest switched on |

The **daily digest** lists stock expiring in the next 30 days, peroxide formers opened more than 6 months ago, and orders waiting for your approval. A digest is only sent when there is something in it.

Each person chooses in the bell's popover whether to receive **emails** for these events and whether to receive the **daily digest**. Both are on by default.

## Email set-up (administrators)

Set an SMTP server in `.env`:

```
EMAIL_URL=smtp+tls://user:password@smtp.example.edu:587
DEFAULT_FROM_EMAIL=chemtlab@example.edu
CHEMTLAB_SITE_URL=https://chemtlab.example.edu   # used for links in emails
```

With the default `consolemail://`, emails are only written to the log.

The Docker worker runs Celery beat, which sends reminders once a day. Without Celery, schedule the management command with cron instead:

```
0 7 * * *  docker compose exec -T backend python manage.py send_reminders
```
