/**
 * #6035 — an audit checklist item's result, deploy 1 of 2.
 *
 *   • `CHECKLIST_RESULTS` is exactly the `ChecklistResult` database enum, in its
 *     order: a value added to one and not the other fails here;
 *   • `NOT_APPLICABLE` is stored and read, and NOT recordable: the checklist
 *     update schema refuses it, as it refuses a string that is no result at
 *     all (both used to reach Prisma, which failed the write at query time);
 *   • every recordable value is accepted, and `null` still means "leave the
 *     result as it is".
 */
import { ChecklistResult } from '@prisma/client';

import {
    CHECKLIST_RESULTS,
    RECORDABLE_CHECKLIST_RESULTS,
    isChecklistResult,
} from '@/lib/audit-checklist-results';
import { UpdateAuditSchema } from '@/lib/schemas';

const update = (result: unknown) =>
    UpdateAuditSchema.safeParse({ checklistUpdates: [{ id: 'item-1', result }] });

describe('the stored values', () => {
    it('are exactly the database enum, in its declaration order', () => {
        expect([...CHECKLIST_RESULTS]).toEqual(Object.values(ChecklistResult));
    });

    it('recognise every stored value and nothing else', () => {
        for (const value of CHECKLIST_RESULTS) expect(isChecklistResult(value)).toBe(true);
        expect(isChecklistResult('PASSED')).toBe(false);
        expect(isChecklistResult('')).toBe(false);
    });
});

describe('what may be recorded (deploy 1 of 2)', () => {
    it('leaves out NOT_APPLICABLE: it is stored and read, and nothing writes it yet', () => {
        expect([...RECORDABLE_CHECKLIST_RESULTS]).toEqual(['NOT_TESTED', 'PASS', 'FAIL']);
        expect(update('NOT_APPLICABLE').success).toBe(false);
    });

    it('refuses a string that is no result at all', () => {
        expect(update('PASSED').success).toBe(false);
        expect(update('pass').success).toBe(false);
    });

    it('accepts every recordable result, and null (leave it as it is)', () => {
        for (const value of RECORDABLE_CHECKLIST_RESULTS) expect(update(value).success).toBe(true);
        expect(update(null).success).toBe(true);
        expect(UpdateAuditSchema.safeParse({ checklistUpdates: [{ id: 'item-1', notes: 'sampled 5' }] }).success).toBe(true);
    });
});
