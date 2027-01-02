# 2027-01-02 — Preparing, releasing and delivering a one-person export

Step 7 of the one-person export (F4; owner decisions of 2027-01-01).

## Design

`DsarPersonExport` is one export of one request: PREPARED, then RELEASED, then
DELIVERED or EXPIRED, or DISCARDED before release. It keeps counts
(`summaryJson`), the restricted keys of the sealed parts that hold rows
(`sealedBy`), the file's SHA-256 and size, who prepared and released it, and
`releasedAlone`. A trigger keeps all of that fixed once written and the status
moving forward only, and admits `releasedAlone` only while the workspace's
`DsarExportSetting.onePersonMayRelease` is on; a CHECK holds the shape of each
status.

Preparing reads the Platform's part and every module's part
(`inPersonExportRead`, the owner's module export's read-only context), builds a
ZIP (`src/lib/dsar-person-export/export-file.ts`) and stores it. Releasing mints
a `dsx_` token, keeps its hash and answers the link once. Delivery claims the
row (`RELEASED` to `DELIVERED`), reads and checks the bytes, takes the file off
the row and releases it through `stored-file-release`; the link and the
releaser's download share that one claim. The daily job ends lapsed links and
unreleased exports the same way.

## Files

| File | Role |
| --- | --- |
| `prisma/migrations/20270414110000_dsar_person_exports/` | the two tables, CHECK, triggers, grants and row policies |
| `src/app-layer/usecases/person-export/person-exports.ts` | prepare, list, release, discard, download, the public open, expiry, the setting |
| `src/lib/dsar-person-export/export-file.ts` | the ZIP and its cover file |
| `src/app/api/t/[tenantSlug]/admin/dsar-requests/[id]/exports/**`, `…/dsar-requests/export-setting` | the handler's and the owner's routes |
| `src/app/api/dsar-export/[token]/route.ts` | the public one-time link |
| `src/app-layer/usecases/module-owner-export.ts` | `inPersonExportRead`, the same read-only context the owner's module export uses |
| `src/app-layer/jobs/executor-registry.ts` | the expiry step of `data-lifecycle` |

## Decisions

- **The file carries everything; the register carries counts.** The person is
  entitled to all of it, so a sealed part is in the file, and only who may
  release it is narrowed: a releaser holds every sealed part's key. Nobody sees
  a value in the product.
- **One delivery, whichever way.** The link and the releaser's download claim
  the same row, so the file is handed over once and deleted; a lost link is a
  new export.
- **The setting lives under the register's route.** A new admin root would
  need its own edition entry; under `dsar-requests` it reaches every edition the
  register does, with its own rule in `route-permissions.ts` for the owner's PUT.
- **The guards that read the tracked file list** were found at 838 bytes from
  Node's default output buffer while building this; that fix went in its own
  pull request.
