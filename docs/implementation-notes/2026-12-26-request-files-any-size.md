# 2026-12-26 — Files of any size on an evidence request: the client's and the firm's templates

**Commit:** see the branch `claude/infleqt-audit-5-upload-screens`

## Design

Two more doors onto "Uploads in pieces" (`docs/cloud-storage.md`, which holds the
table of doors and of what happens when a request moves).

```
client/layout ── UploadsHost ── /client/uploads ───────────── getClientCtx ── CLIENT_UPLOADS
(app)/layout ─── UploadsHost ┬─ /uploads ──────────────────── getTenantCtx ── STAFF_UPLOADS
   (audit edition only)      └─ /…/template-uploads ── requirePermission ── REQUEST_TEMPLATE_UPLOADS
                                                                                   │
                      the ordinary upload ──► the same check, the same record ◄────┘
```

A door used to be a set of purpose names over one registry. It is now the rules
themselves, so a route handed the client's door has no staff rule to run, whatever
a row or a body says.

## Files

| File | Role |
|---|---|
| `services/stored-upload-rules.ts` | What a purpose and a door are |
| `usecases/client-evidence-requests.ts` | `CLIENT_UPLOADS`, one record function for both ways, the submit guard |
| `usecases/evidence-request-templates.ts` | `REQUEST_TEMPLATE_UPLOADS`, the same, now under the request's lock |
| `usecases/stored-uploads.ts` | Ends an upload whose record is gone (`isStillTaken`) |
| `context-system.ts` | `resolveClientContext`, a Client for the finishing job |
| `20270226100000_stored_upload_request_files` | Two names in one CHECK |

## Decisions

- **A request that takes no files right now does not end the upload.** A colleague
  may recall it, or the auditor return it, and hours of sending on a slow line would
  be gone. It waits, refused by name at each step, until it runs out at 48 hours. A
  record that is gone ends it at once, because the person has only three places.
- **Submitting waits for the submitter's own files.** The alternative was to accept
  the submission and refuse the file afterwards, which the person learns too late.
  Only what the submitter can cancel, or what the server will save in minutes, holds
  it back, so nobody else can keep a request from being submitted.
- **A Client's file is taken under the request's lock** (`assertTakenInTx`).
  Submitting counts the files on their way under that lock; taking the file used
  to be a plain update, so a colleague could submit between the last question and
  the update, both succeeded, and the job then threw the whole file away. Now one
  waits for the other. The upload's row is locked before the request's, the order
  the finishing job takes them in.
- **An arrived file holds the request until its job has been silent for an hour**,
  not until an hour after it arrived. Two files are saved at a time in the whole
  deployment and one of a workspace, so a file can wait longer than that for its
  turn. The job marks the row while it saves the file and each time it asks
  (`updatedAt`). A workspace cannot see the others' files that hold the turns, so
  the mark has to be on its own row.
- **A file that cannot be saved stops holding it after an hour of failing.** The job
  of such a file is asked for again for a week and marks the row each time, and an
  arrived file cannot be cancelled, so the request would have waited that week.
  `failingSince` is the first fault. The file is kept and tried again: once the
  request is recalled or returned it may still be saved. A day after arrival no file
  holds, because a job that is killed leaves no fault.
- **The finishing job builds the Client again** rather than trusting the level at the
  start: `resolveMemberContext` carries no `ctx.client`, so without
  `resolveClientContext` a Client's file would always end as refused.
- **A template now takes the request's lock.** Its cap was counted without one, so
  two files at once could make an eleventh. A file that arrives minutes after it was
  begun makes that likelier.
- **A request asked with a large template opens before the template arrives.** The
  form attaches small files first, as before. Keeping the request a draft until a
  file of hours has arrived would leave the auditor to remember it, so the form says
  the client sees the template once it is saved.
- **Three unfinished files count across doors**, so the panel, when that limit
  refuses, shows the unfinished files of every door of the frame.
- **The client's limits carry no size.** `uploadLimits` states the types alone.
