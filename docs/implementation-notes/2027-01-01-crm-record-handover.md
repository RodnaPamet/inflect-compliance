# 2027-01-01 — Handing over a departed owner's private CRM records

## Design

A PRIVATE account or contact is its owner's alone (`visibleRecordWhere`,
`visiblePersonWhere`, the task row policy `task_visible_to`), the workspace
OWNER included. Once the owner leaves, nobody can open it. A sales manager (a
person holding `crm.team_manage`) now gives every private record of a former
member to one member who can read CRM, at `admin/crm/record-handover`.

One batch of at most `CRM_HANDOVER_BATCH` accounts per transaction, under an
advisory lock per workspace and former owner:

1. refuse when the former owner is an active member again;
2. refuse a new owner who cannot read CRM or holds no seat;
3. release the former owner as the reader of the tasks about those accounts
   (`crm_release_departed_owner_tasks`);
4. move the accounts and the former owner's deals at them;
5. reassign the open tasks (`TASK_REASSIGNED`, `cause: OWNER_LEFT`);
6. make every task about them readable by the new owner alone
   (`crm_keep_handed_over_tasks_private`);
7. move the former owner's private contacts;
8. one `CRM_RECORDS_HANDED_OVER` audit row, ids and counts.

`more: true` says another batch is left; the page asks again.

## Decisions

- Steps 3 and 6 are SECURITY DEFINER functions, because the task row policy
  hides a task naming another reader even from a manager, so the caller's own
  transaction cannot update it. Each function repeats every condition the
  usecase asks (workspace, person, CRM held, batch size, the former owner has
  no active membership, the accounts are private and owned by the named
  person) and returns 0 otherwise. Their owner is a NOLOGIN role with only the
  column grants the two updates need.
- Records stay PRIVATE. The manager chose who owns them, not who sees them;
  the new owner can share them.
- Private notes stay with their author: they are the author's alone by design.
- "Left" is read when the handover runs, never from a flag: a former owner who
  comes back is refused.
