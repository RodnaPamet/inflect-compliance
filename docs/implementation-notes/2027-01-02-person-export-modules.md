# 2027-01-02 — CRM's part of a one-person export, and the module hook

Step 4 of the one-person export (F4).

## Design

Each module answers for its own records through a declared exporter
(`src/lib/modules/<m>/person-export.ts`, a SEAM from
`usecases/person-export/hooks.ts`), which reads the module's own manifest with
`collectPersonSection`. `readModulePersonSections`
(`usecases/person-export/module-sections.ts`) calls each in a READ ONLY
transaction of the workspace that holds that module to read and nothing more:
the same context the owner's module export reads under (`exportReadContext`,
now exported from `module-owner-export.ts`). A module is read whether or not
the workspace still uses it, because what it holds is held either way.

CRM's exporter reads every record, a seller's private ones included, and finds
a contact both by its id and by the keyed hashes of its address and number,
which is how consent, suppressions, mail and campaign deliveries name it. Rows
found by a hash come with their own fields, as a subject's do.

## Files

| File | Role |
| --- | --- |
| `src/lib/dsar-person-export/collect.ts` | `KEY` columns searched with the hashes given |
| `src/app-layer/usecases/person-export/types.ts` | the exporter's interface |
| `src/app-layer/usecases/person-export/hooks.ts` | each module's exporter |
| `src/app-layer/usecases/crm/person-export.ts`, `src/lib/modules/crm/person-export.ts` | CRM's exporter and its entry point |
| `src/app-layer/usecases/person-export/module-sections.ts` | every module's part, each in its own read |
| `eslint-rules/module-boundaries.js` | the new SEAM and the types file |

## Decisions

- **A private CRM record is in the export.** The workspace answers for what it
  holds; who owns the record in CRM does not change that. The handler reads it
  only inside the export, never through CRM's screens.
- **The hashes come from the contact, never from the request.** A caller cannot
  pass a hash to search with, so the export cannot be turned into a lookup of
  somebody else's address.
- **A module's tables are read only by its own exporter.** The reader walks
  models by name, which the static module-data-access guard cannot see, so the
  rule is kept by placement: each exporter is given only its own manifest.
