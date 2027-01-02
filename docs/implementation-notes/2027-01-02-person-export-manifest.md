# 2027-01-02 — Every column that can name a person is classified

Step 2 of the one-person export (F4).

## Design

The export must find everything the product holds about one person, and stay
complete as the product grows. So each model with a column that can name a
person is listed in the manifest of the module that owns it, with what the
export does with each such column:

| Use | Meaning |
| --- | --- |
| `SUBJECT` | the row is about the person; its own fields are exported |
| `NAMED` | the row names the person in a role (owner, assignee, approver, who recorded it); the export lists the record, the role and its dates, not its contents |
| `KEY` | a keyed hash of an address or a number, searched to find the person's records, never exported |
| `leftOut` | neither searched nor exported, with the reason the export's cover file repeats |

A column named like a stamp of who did something (`…ByUserId`, `…ById`,
`actorUserId`) is `NAMED` unless its model says otherwise, so a manifest lists
only the columns that need a decision. A model with stamps alone is still
listed, as `{}`, so a new model is never missed.

`tests/guardrails/person-export-manifest.test.ts` derives the population from
the schema: a foreign key to `User`, `Employee` or `CrmPerson`; a `String`
column whose name ends in `UserId`, `EmployeeId` or `PersonId`; and a keyed
hash the person-column list names. It fails on an unlisted model, an undecided
column, a stale entry, an entry in another owner's manifest, and a `leftOut`
without a reason.

## Files

| File | Role |
| --- | --- |
| `src/lib/dsar-person-export/manifest-types.ts` | the four uses and the stamp rule |
| `src/lib/dsar-person-export/platform-manifest.ts` | Platform, GRC and Audit models |
| `src/lib/modules/{crm,erp,pm}/person-export-manifest.ts` | each module's models |
| `tests/guardrails/person-export-manifest.test.ts` | the population check |

## Decisions

- **One manifest per owner.** A module's manifest lives in its own tree, so the
  module's exporter (a later step) reads only its own models and the module
  boundary holds. Platform's manifest also holds GRC and Audit, the legacy
  product, which has no module tree.
- **The first classification is by rule, then corrected by hand.** `userId`,
  `employeeId` and `personId` start as `SUBJECT`, other person ids as `NAMED`,
  and hashes as `KEY`. Audit rows and decision logs name their actor, so they
  are `NAMED`; a reset token, a chat provider's own id and bank account hashes
  are left out, each with its reason. Each exporter step reviews its module's
  entries as it reads them.
- **Content columns are not keys.** A name or an address on a row is exported
  with the row; only ids and keyed hashes find a person. A plain address with no
  hash (an invitation's, for example) finds nobody, and the step that exports
  invitations reads them by the account's own address.
