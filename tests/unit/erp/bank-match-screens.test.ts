/**
 * What the bank work screens offer is what the bank usecases admit (Inflect
 * Business P20.3): each answer is compared with the gate the act itself asks,
 * over every combination of the keys and every kind of caller, so a page
 * cannot show a button the API refuses.
 */
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: jest.fn().mockResolvedValue(undefined),
    }),
);
jest.mock('@/lib/server/module-grants.server', () => ({
    assertTenantHoldsModule: jest.fn().mockResolvedValue(undefined),
}));

import { makeRequestContext } from '../../helpers/make-context';
import { strictMock } from '../../helpers/strict-mock';
import type { RequestContext } from '@/app-layer/types';
import { mayProposeErpBankMatch, mayReadErpBank } from '@/app-layer/usecases/erp/bank-match-screens';
import { assertErpBank, assertErpBankPerson } from '@/app-layer/usecases/erp/policy';

const CALLERS: Record<string, Partial<RequestContext>> = {
    person: {},
    'API key': { apiKeyId: 'key-1' },
    agent: { agentId: 'agent-1' },
    job: { actorType: 'JOB' },
};

function ctxWith(keys: { view: boolean; manage: boolean; bank: boolean }, caller: Partial<RequestContext>): RequestContext {
    const base = makeRequestContext('EDITOR', { userId: 'u-1', tenantId: 't-1', ...caller });
    return {
        ...base,
        appPermissions: {
            ...base.appPermissions,
            erp: { ...base.appPermissions.erp, bank_view: keys.bank },
            erp_accounting: {
                view: keys.view, records_manage: false, accounting_manage: keys.manage, accounting_approve: false, filings_manage: false,
            },
        },
    } as RequestContext;
}

const admitted = (gate: Promise<void>) => gate.then(() => true, () => false);

const CASES = Object.keys(CALLERS).flatMap((caller) =>
    [false, true].flatMap((view) => [false, true].flatMap((manage) => [false, true].map((bank) => ({ caller, view, manage, bank })))),
);

describe('the bank work screens', () => {
    it.each(CASES)('offer $caller (view $view, manage $manage, bank $bank) what the gates admit', async ({ caller, ...keys }) => {
        const ctx = ctxWith(keys, CALLERS[caller]);
        const reads = await admitted(assertErpBank(ctx, 'view'));
        const proposes = await admitted(assertErpBankPerson(ctx, 'accounting_manage'));
        expect(mayReadErpBank(ctx)).toBe(reads);
        expect(mayProposeErpBankMatch(ctx)).toBe(reads && proposes);
    });

    it('offer proposing to a person who keeps the books and holds bank access, and to nobody else', () => {
        const offered = CASES.filter(({ caller, ...keys }) => mayProposeErpBankMatch(ctxWith(keys, CALLERS[caller])));
        expect(offered).toEqual([{ caller: 'person', view: true, manage: true, bank: true }]);
    });
});
