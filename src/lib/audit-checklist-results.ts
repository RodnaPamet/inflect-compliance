/**
 * AN AUDIT CHECKLIST ITEM'S RESULT (#6035).
 *
 * `CHECKLIST_RESULTS` is every value the `ChecklistResult` column can hold, in
 * the enum's declaration order. `RECORDABLE_CHECKLIST_RESULTS` is the values a
 * person may record: the checklist update schema accepts these and nothing
 * else, and the checklist's result picker offers exactly these.
 *
 * `NOT_APPLICABLE` reached the database in deploy 1 of 2 (migration
 * `20261129130000_checklist_result_not_applicable`, #6052), which taught every
 * reader and wrote nothing: a Prisma client meeting a stored value it was not
 * generated with fails the whole read. Deploy 2 (#6035) made it recordable, in
 * a commit of its own: reverting that commit withdraws it from every writer at
 * once, while every reader keeps reading the rows already stored.
 *
 * Client-safe: no server imports, so the result picker can hold it.
 */

/** Every stored value, in the enum's declaration order. */
export const CHECKLIST_RESULTS = ['NOT_TESTED', 'PASS', 'FAIL', 'NOT_APPLICABLE'] as const;

export type ChecklistResultValue = (typeof CHECKLIST_RESULTS)[number];

/** The values a person may record: every stored value, since deploy 2. */
export const RECORDABLE_CHECKLIST_RESULTS = [
    'NOT_TESTED',
    'PASS',
    'FAIL',
    'NOT_APPLICABLE',
] as const satisfies readonly ChecklistResultValue[];

export type RecordableChecklistResult = (typeof RECORDABLE_CHECKLIST_RESULTS)[number];

/** Whether a stored string is one of the column's values. */
export function isChecklistResult(value: string): value is ChecklistResultValue {
    return (CHECKLIST_RESULTS as readonly string[]).includes(value);
}
