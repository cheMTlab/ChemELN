# Notifications & reminders

Your badge at the top right (your initials) collects everything that needs you: a red count on it shows unread notifications, and clicking it opens them together with your account menu. It lists:

| Event | Who is told |
|---|---|
| An order is submitted | People with the *order approver* capability in the group |
| An order is approved, rejected, ordered or received | The person who requested it |
| An experiment is signed | The group's PIs (a witness is needed) |
| An experiment is witnessed | Its author |
| A structure-studio calculation (xtb/CREST) finishes or fails | The person who started it |
| Daily digest | Anyone with the digest switched on |

The **daily digest** lists stock expiring in the next 30 days, peroxide formers opened more than 6 months ago, and orders waiting for your approval. A digest is only sent when there is something in it.

Each person chooses under *Email notifications* in that menu whether to receive **emails** for these events and whether to receive the **daily digest**. Both are on by default.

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

## Group messages, @mentions and tasks
Each research group has a message board (**Messages** in the menu).
- Type **@** to pick someone from the group; **@all** calls in the whole group. The people mentioned get a notification (and an email if they have email notifications on).
- Tick **This is a task** to make the message a task for the people mentioned, with an optional due date. They (or the author, or the PI) tick it off when done, and the author is told. Open tasks for you are listed on Home and at the top of the board.
- Replies form a thread under the message; the author of the message is told about replies.
- Everyone in the group reads the board; PIs, PostDocs, PhDs and students write. Only members of the group can be mentioned, and boards are private to their group.
