# 2027-01-01 — A data subject request names any kind of person

## Design

The register (`DataSubjectRequest`) named its subject only as an account
(`userId`). A person on the payroll who never signed in, or a customer's contact
in CRM, could not be the subject of a request, so their requests were kept
outside the product. This is step 1 of the one-person export: every later step
reads whom the request is about from here.

`subjectKind` says which kind the request names:

| Kind | Column | Seen by |
| --- | --- | --- |
| `ACCOUNT` | `userId` | every workspace the account agreed to belong to, or the one that recorded it (unchanged) |
| `EMPLOYEE` | `employeeId` (foreign key, `ON DELETE SET NULL`) | the recording workspace alone |
| `CRM_CONTACT` | `crmPersonId` (plain id) | the recording workspace alone |

The register's filter and its row policy add one branch each: a request that is
not about an account is visible where `recordedInTenantId` is the workspace.

A CRM contact is reached through CRM's declared step, a new SEAM
(`usecases/data-subject-hooks.ts` → `src/lib/modules/crm/data-subjects.ts`):
recording asks CRM whether the handler may open the contact, and listing asks
CRM for the names the reader may see.

## Files

| File | Role |
| --- | --- |
| `prisma/schema/enums.prisma`, `auth.prisma`, `personnel.prisma` | `DataSubjectKind`, the two new columns, the relation |
| `prisma/migrations/20270414100000_dsar_subject_kinds` | columns, CHECK, trigger, row policy |
| `src/app-layer/usecases/dsar-register.ts` | records and lists each kind |
| `src/app-layer/usecases/data-subject-{types,hooks}.ts`, `crm/data-subjects.ts`, `src/lib/modules/crm/data-subjects.ts` | CRM's part, through the seam |
| `src/app-layer/jobs/dsar-erasure-request.ts` | the erasure refuses `NOT_AN_ACCOUNT` |
| `src/app/api/t/[tenantSlug]/admin/dsar-requests/route.ts`, the register page | the form names the kind |

## Decisions

- **No foreign key into CRM.** `module-schema-relations` forbids a key from
  Platform into a module's table, and the register outlives the module. CRM's
  step answers for the id instead.
- **A handler records a request only for a contact they may open.** A private
  contact is its seller's; the export (a later step) reads every record, but
  recording one does not open it to the handler.
- **The subject is fixed, in the database.** A request about one person that
  could be pointed at another would make the export's "who" a question of who
  last edited the row. An id may still go to NULL, which the erasure and a
  deleted employee record need.
- **An employee is of the recording workspace, in the database too.** The
  usecase filters by tenant; the trigger refuses another workspace's employee
  for any writer, because the table has no `tenantId` of its own to key on.
- **The erasure refuses the new kinds.** It deletes an account, and they have
  none. Their erasure is a later decision, beside the export.
- **`userId` alone still records an account.** A body naming only `userId` is
  read as an account, so the API keeps its old shape.
