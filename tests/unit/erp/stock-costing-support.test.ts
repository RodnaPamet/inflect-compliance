/**
 * What the stock-costing usecases share (Inflect Business P26.1): a refusal by
 * the database reaches the caller by its own name, and an account is refused
 * for what is wrong with it.
 */
import type { PrismaTx } from '@/lib/db-context';
import { ConflictError } from '@/lib/errors/types';
import { makeRequestContext } from '../../helpers/make-context';
import { reasonOf } from '../../helpers/erp-ledger-fixture';
import {
    assertCostingAccounts, cleanCostingAccount, cleanCostingDay, cleanCostingLabel, readCostingBook, rethrowCostingGuard,
} from '@/app-layer/usecases/erp/costing/support';

const ctx = makeRequestContext('OWNER');
const refused = (work: () => unknown) => reasonOf(Promise.resolve().then(work));

describe('the database\'s refusals', () => {
    const own: Record<string, RegExp> = {
        ERP_COST_ITEM_VALUED: /keeps its cost class/,
        ERP_COST_TRANSFER_OPEN: /Finish the transfer first/,
        ERP_COST_PERIOD: /No month is open/,
        ERP_COST_NEGATIVE: /never worth less than nothing/,
        ERP_CLOSE_SELF_APPROVAL: /Somebody else approves/,
    };
    const shared = [
        'ERP_COST_FIXED', 'ERP_COST_DECISION', 'ERP_COST_BOOK', 'ERP_COST_START', 'ERP_COST_STATE', 'ERP_COST_DERIVED', 'ERP_COST_POOL', 'ERP_COST_ENTRY_ORDER',
        'ERP_COST_BATCH', 'ERP_COST_POLICY', 'ERP_COST_EVENT', 'ERP_COST_OPENING', 'ERP_COST_ADJUSTMENT', 'ERP_COST_LAYER', 'ERP_COST_LAYERS', 'ERP_COST_UNBALANCED',
        'ERP_COST_HOLD', 'ERP_EXPORT_STEP', 'ERP_EXPORT_FIXED', 'ERP_EXPORT_REVISION', 'ERP_EXPORT_INCOMPLETE',
    ];
    const thrownFor = (reason: string): unknown => {
        try {
            rethrowCostingGuard(new Error(`${reason}: refused by a trigger`));
        } catch (err) {
            return err;
        }
        return null;
    };

    it.each(Object.entries(own))('says what %s means', (reason, sentence) => {
        const err = thrownFor(reason);
        expect(err).toBeInstanceOf(ConflictError);
        expect(err).toMatchObject({ message: expect.stringMatching(sentence), details: { reason } });
    });

    it.each(shared)('passes %s on by name', (reason) => {
        expect(thrownFor(reason)).toBeInstanceOf(ConflictError);
        expect(thrownFor(reason)).toMatchObject({ details: { reason } });
    });

    it('leaves any other error as it is', () => {
        const other = new Error('connection lost');
        expect(() => rethrowCostingGuard(other)).toThrow(other);
        const unknownReason = new Error('ERP_SOMETHING_ELSE: refused');
        expect(() => rethrowCostingGuard(unknownReason)).toThrow(unknownReason);
    });
});

describe('what a person typed', () => {
    it('takes a real day, a name and an account code, and refuses anything else', async () => {
        expect(cleanCostingDay('2026-02-28', 'day')).toBe('2026-02-28');
        expect(cleanCostingLabel('  Spare parts ')).toBe('Spare parts');
        expect(cleanCostingAccount('304', 'inventoryAccount')).toBe('304');
        for (const bad of ['2026-02-30', '28.02.2026', undefined]) expect(await refused(() => cleanCostingDay(bad, 'day'))).toBe('ERP_FIELD_INVALID');
        for (const bad of ['   ', 7, 'x'.repeat(121)]) expect(await refused(() => cleanCostingLabel(bad))).toBe('ERP_FIELD_INVALID');
        for (const bad of ['cash', '', null]) expect(await refused(() => cleanCostingAccount(bad, 'inventoryAccount'))).toBe('ERP_FIELD_INVALID');
    });

    it('answers a book id that could not be one without reading anything', async () => {
        const db = { erpBook: { findFirst: jest.fn() } };
        expect(await reasonOf(readCostingBook(db as unknown as PrismaTx, ctx, ''))).toBe('status-404');
        expect(db.erpBook.findFirst).not.toHaveBeenCalled();
    });
});

describe('the accounts a value is kept on', () => {
    const open = { code: '709', kind: 'POSTING', controlKind: 'NONE', restricted: false, requiredDimensions: [] as string[], effectiveTo: null as Date | null };
    const ask = (row: object | null, wanted: { keeps?: 'INVENTORY'; mayKeep?: 'INVENTORY' } = {}) => {
        const db = { erpAccount: { findMany: async () => (row ? [{ ...open, ...row }] : []) } };
        return reasonOf(assertCostingAccounts(db as unknown as PrismaTx, ctx, 'book', [{ field: 'otherAccount', code: '709', ...wanted }]));
    };

    it('takes an open posting account no subledger keeps', async () => {
        expect(await ask({})).toBe('resolved');
        expect(await ask({ controlKind: 'INVENTORY' }, { keeps: 'INVENTORY' })).toBe('resolved');
        expect(await ask({ controlKind: 'INVENTORY' }, { mayKeep: 'INVENTORY' })).toBe('resolved');
    });

    it('refuses the rest, each for its own reason', async () => {
        expect(await ask(null)).toBe('ERP_COST_ACCOUNT_UNKNOWN');
        expect(await ask({}, { keeps: 'INVENTORY' })).toBe('ERP_COST_ACCOUNT_REFUSED');
        for (const bad of [{ kind: 'HEADING' }, { restricted: true }, { effectiveTo: new Date() }, { controlKind: 'PAYABLE' }, { controlKind: 'INVENTORY' }]) {
            expect(await ask(bad)).toBe('ERP_COST_ACCOUNT_REFUSED');
        }
        expect(await ask({ controlKind: 'PAYABLE' }, { mayKeep: 'INVENTORY' })).toBe('ERP_COST_ACCOUNT_REFUSED');
        expect(await ask({ requiredDimensions: ['PROJECT'] })).toBe('ERP_COST_ACCOUNT_DIMENSION');
    });
});
