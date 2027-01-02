# Answering an access request with a one-person export

An access request (GDPR Art. 15) is answered with one file of everything this
workspace holds about the person. Two people do it: one prepares the export,
another releases it. The person receives a link that opens once. How the export
is built is in `docs/dsar.md`, "The one-person export".

## Before you start

- The request is in the register (**Admin → Data subject requests**), of type
  **Export**, and **Verified**: you have checked who is asking. An export is not
  prepared before that.
- You hold the register's manage permission. So does the person who will
  release it, and they also hold access to every sealed part the export holds:
  pay, sickness, and an individual's trade. The export tells you which.
- Neither of you is the person the request is about.

## Steps

1. Open the request in the register. Under **Export for the person**, choose
   **Prepare export**. The panel shows how many records were found and whether
   any part is sealed. You never see a value; the file is for the person.
2. If a table held more records than one export reads, the panel says so and
   the file's cover says which table. Tell the person and ask the engineering
   team before you release it.
3. Ask a second person to open the same request and choose **Release**. The
   link is shown to them once. It opens once and for seven days.
4. They send the link to the person by the channel the request came in. If the
   link cannot be used, they choose **Download instead** and send the file by
   another secure channel. Either way the file is handed over once.
5. Move the request to **Completed** and note how it was sent.

Where an owner has switched on **One person may prepare and release**, the
preparer may release their own export. The export then says, for good, that one
person did both.

## When something goes wrong

- **The link expired or was lost.** Nothing can be sent again from the old
  export: its file is gone. Prepare a new one.
- **Nobody released it.** A prepared export nobody released within seven days
  is discarded by the daily job, and its file deleted. Prepare a new one when
  the second person is available, or discard it yourself.
- **"Nothing in this workspace names this person."** The workspace holds no
  record of them. Answer the request saying so.
- **The person belongs to several workspaces.** Each workspace answers for its
  own records. Tell the person to ask each one, or pass the request on.

## What is kept

The export row keeps who prepared and released it, when, whether one person
did both, how many records each table held, and the file's SHA-256, so you can
show later exactly what was sent. The file itself is deleted once delivered or
expired.
