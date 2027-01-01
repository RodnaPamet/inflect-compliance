/**
 * The link types a module's own task writer uses are nobody else's.
 *
 * `TaskLinkEntityType` holds CRM's `ACCOUNT` and `DEAL`, and ERP's
 * `EMPLOYMENT`, `PURCHASE_ORDER`, `STOCK_EXCEPTION`, `REORDER_PROPOSAL`,
 * `CLOSE_ITEM`, `PAYMENT_BATCH` and `CUTOVER_ITEM` (P05.1, P22, P25, P18, P21,
 * P27). The generic link request must name none of them: it would attach a task
 * to a module's record without asking whether the workspace holds the module, or
 * whether the person may see that record.
 *
 * Every value the database knows is either accepted by the generic schema or
 * listed here, so a new value is classified before it ships.
 */
import { TaskLinkEntityType } from '@prisma/client';
import { AddTaskLinkSchema } from '@/lib/schemas';

const MODULE_OWNED = [
    'ACCOUNT',
    'CLOSE_ITEM',
    'CUTOVER_ITEM',
    'DEAL',
    'EMPLOYMENT',
    'FILING_DUTY',
    'PAYMENT_BATCH',
    'PURCHASE_ORDER',
    'REORDER_PROPOSAL',
    'STOCK_EXCEPTION',
];

const accepts = (entityType: string) => AddTaskLinkSchema.safeParse({ entityType, entityId: 'cmrecord' }).success;

describe('the generic task link request', () => {
    it.each(MODULE_OWNED)('refuses %s, which its module attaches itself', (entityType) => {
        expect(Object.values(TaskLinkEntityType)).toContain(entityType);
        expect(accepts(entityType)).toBe(false);
    });

    it('accepts every other link type the database knows', () => {
        const refused = Object.values(TaskLinkEntityType).filter((value) => !accepts(value));
        expect(refused.sort()).toEqual(MODULE_OWNED);
    });
});
