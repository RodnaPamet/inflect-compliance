/**
 * What the bank screens may offer (`usecases/erp/bank-match-screens.ts`):
 * the same answer the usecases give, so a page never shows a button the API
 * would refuse. Bank access is a person's, given one by one, so no built-in
 * role opens the bank on its own and no key, agent or job is offered an act.
 */
import { mayCorrectErpBankTransaction, mayProposeErpBankMatch, mayReadErpBank } from '@/app-layer/usecases/erp/bank-match-screens';
import type { RequestContext } from '@/app-layer/types';
import { getPermissionsForRole, type PermissionSet } from '@/lib/permissions';
import { makeRequestContext } from '../../helpers/make-context';

type Held = Partial<PermissionSet['erp_accounting']> & { bank_view?: boolean };
const permissionsWith = ({ bank_view = false, ...accounting }: Held): PermissionSet => {
    const p = getPermissionsForRole('READER');
    return {
        ...p,
        erp: { ...p.erp, bank_view },
        erp_accounting: { ...p.erp_accounting, view: false, accounting_manage: false, accounting_approve: false, ...accounting },
    };
};
const ctxWith = (held: Held, rest: Partial<RequestContext> = {}) =>
    makeRequestContext('EDITOR', { appPermissions: permissionsWith(held), ...rest });

const ALL = { view: true, bank_view: true, accounting_manage: true, accounting_approve: true } as const;

describe('reading the bank', () => {
    test('needs ERP access and the person\'s own bank access', () => {
        expect(mayReadErpBank(ctxWith({ view: true, bank_view: true }))).toBe(true);
        expect(mayReadErpBank(ctxWith({ view: true }))).toBe(false);
        expect(mayReadErpBank(ctxWith({ bank_view: true }))).toBe(false);
    });

    test.each(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR'])('%s alone does not open it', (role) => {
        expect(mayReadErpBank(makeRequestContext(role))).toBe(false);
    });

    test('a context that carries no permissions reads nothing', () => {
        expect(mayReadErpBank({ ...ctxWith(ALL), appPermissions: undefined } as unknown as RequestContext)).toBe(false);
    });
});

describe('proposing and correcting', () => {
    test('a bookkeeper proposes, an approver corrects, and each needs bank access', () => {
        const keeper = ctxWith({ view: true, bank_view: true, accounting_manage: true });
        const approver = ctxWith({ view: true, bank_view: true, accounting_approve: true });
        expect([mayProposeErpBankMatch(keeper), mayCorrectErpBankTransaction(keeper)]).toEqual([true, false]);
        expect([mayProposeErpBankMatch(approver), mayCorrectErpBankTransaction(approver)]).toEqual([false, true]);
        const noBank = ctxWith({ ...ALL, bank_view: false });
        expect([mayProposeErpBankMatch(noBank), mayCorrectErpBankTransaction(noBank)]).toEqual([false, false]);
    });

    test.each<[string, Partial<RequestContext>]>([
        ['an API key', { apiKeyId: 'key-1' }],
        ['an agent', { agentId: 'agent-1' }],
        ['a job', { actorType: 'JOB' }],
    ])('%s is offered neither, whatever it may read', (_name, over) => {
        const ctx = ctxWith(ALL, over);
        expect(mayProposeErpBankMatch(ctx)).toBe(false);
        expect(mayCorrectErpBankTransaction(ctx)).toBe(false);
    });
});
