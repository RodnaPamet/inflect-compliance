# 2027-01-02 — The Platform's part of a one-person export

Step 3 of the one-person export (F4).

## Design

`collectPersonSection` (`src/lib/dsar-person-export/collect.ts`) reads, for one
manifest, what a workspace holds about one person: for each model and each of
its person columns that can name this kind of person (an account, an employee,
a CRM contact), the rows where that column is the person's id, in the
workspace only.

- `SUBJECT` rows come with their own fields, less any field that holds a
  secret or key material (`isSecretField`: tokens, hashes, password, seed,
  signature, anything encrypted as a key).
- `NAMED` rows come as the record's id, the column (the person's role in it)
  and its dates, never their contents.
- `KEY` and `leftOut` columns are listed as not read, with the reason.
- A model with no `tenantId` is held across workspaces and is not read unless
  the caller names it; the Platform names only `User`, the person's own
  account row.
- Each read asks for one row past the cap and reports a cut as `truncated`.

The kind of person a column names comes from its foreign key's model, else
its name (`…UserId` and stamps: an account; `…EmployeeId`: an employee;
`…PersonId`: a CRM contact).

`readPlatformPersonSection` (`usecases/person-export/platform-section.ts`) reads
the request the handler may see, takes the person it names and collects the
Platform manifest in one read transaction of the workspace.

## Files

| File | Role |
| --- | --- |
| `src/lib/dsar-person-export/collect.ts` | the reader over a manifest |
| `src/lib/db/model-delegate.ts` | a model's delegate by name, shared with the data lifecycle sweeps |
| `src/app-layer/usecases/person-export/platform-section.ts` | the Platform's section |
| `src/lib/dsar-person-export/platform-manifest.ts` | the assistant's tables left out, with the reason |

## Decisions

- **One workspace answers for its own records.** Each customer workspace is the
  controller of what it holds, so an export answers for the workspace that
  recorded the request, and a person who belongs to several asks each. Sessions,
  sign-in methods and other tables held across workspaces are not read; the
  person's account row is.
- **The assistant's conversations are left out.** A row policy keeps them to
  the person, who reads and deletes them in the product; no handler can read
  them, and reading them around the policy would be a new side door.
- **The model lookup by name moved into one helper.** The soft-delete and
  retention sweeps did it with a cast through `unknown` each; they and the
  export now share `modelDelegate`, so the count of such casts goes down.
