/**
 * ERP's policy and value rules (Inflect Business P14.1), without a database:
 * which key each act asks, which refusals are recorded, what counts as a
 * person, and how names, countries, currencies, amounts and registration
 * numbers are stored.
 */
const appendAuditEntry = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => appendAuditEntry(...a),
    }),
);
const assertTenantHoldsModule = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/server/module-grants.server', () => ({
    assertTenantHoldsModule: (...a: unknown[]) => assertTenantHoldsModule(...a),
}));

import { makeRequestContext } from '../../helpers/make-context';
import { strictMock } from '../../helpers/strict-mock';
import type { RequestContext } from '@/app-layer/types';
import {
    assertErp,
    assertErpCommandId,
    assertErpPerson,
    erpFingerprint,
    erpPageSize,
    erpStaleVersion,
    holdsErpKey,
    isErpPerson,
    isErpRecordId,
    ERP_PAGE_DEFAULT,
    ERP_PAGE_MAX,
} from '@/app-layer/usecases/erp/policy';
import {
    erpCountryCode,
    erpCurrency,
    erpDecimal,
    erpNameKey,
    erpPercentToBp,
    erpRegistrationNumber,
} from '@/lib/erp/normalize';

type Bag = Record<'view' | 'records_manage' | 'accounting_manage' | 'accounting_approve' | 'filings_manage', boolean>;

function ctxWith(keys: Partial<Bag>, overrides: Partial<RequestContext> = {}): RequestContext {
    const base = makeRequestContext('EDITOR', { userId: 'u-1', tenantId: 't-1', ...overrides });
    const full: Bag = {
        view: false, records_manage: false, accounting_manage: false, accounting_approve: false, filings_manage: false,
        ...keys,
    };
    return { ...base, appPermissions: { ...base.appPermissions, erp_accounting: full } } as RequestContext;
}

beforeEach(() => {
    appendAuditEntry.mockClear();
    assertTenantHoldsModule.mockReset().mockResolvedValue(undefined);
});

describe('assertErp', () => {
    it('admits a holder of the key once the workspace holds ERP', async () => {
        await expect(assertErp(ctxWith({ records_manage: true }), 'records_manage')).resolves.toBeUndefined();
        expect(assertTenantHoldsModule).toHaveBeenCalledWith(expect.anything(), 'ERP');
        expect(appendAuditEntry).not.toHaveBeenCalled();
    });

    it('refuses a caller without the key, naming it, and records the refusal', async () => {
        await expect(assertErp(ctxWith({ view: true }), 'accounting_manage', 'ErpBook', 'b-1')).rejects.toMatchObject({
            status: 403,
        });
        expect(appendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'AUTHZ_DENIED', entity: 'ErpBook', entityId: 'b-1', detailsJson: expect.objectContaining({ reason: 'ERP_ACCOUNTING_MANAGE_REQUIRED' }) }),
        );
    });

    it('asks the module before the key, so a workspace without ERP writes no refusal row', async () => {
        assertTenantHoldsModule.mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }));
        await expect(assertErp(ctxWith({}), 'view')).rejects.toMatchObject({ status: 404 });
        expect(appendAuditEntry).not.toHaveBeenCalled();
    });

    it('reads a missing erp_accounting bag as holding nothing', () => {
        const ctx = makeRequestContext('EDITOR');
        const bare = { ...ctx, appPermissions: { ...ctx.appPermissions, erp_accounting: undefined } } as unknown as RequestContext;
        expect(holdsErpKey(bare, 'view')).toBe(false);
    });
});

describe('the Auditor role', () => {
    it('reads the accounting books and changes nothing', () => {
        const ctx = makeRequestContext('AUDITOR');
        expect(holdsErpKey(ctx, 'view')).toBe(true);
        for (const key of ['records_manage', 'accounting_manage', 'accounting_approve', 'filings_manage'] as const) {
            expect(holdsErpKey(ctx, key)).toBe(false);
        }
    });
});

describe('a person', () => {
    it('is a signed-in user, never a key, an agent or a job', () => {
        expect(isErpPerson(ctxWith({}))).toBe(true);
        expect(isErpPerson(ctxWith({}, { apiKeyId: 'k-1' }))).toBe(false);
        expect(isErpPerson(ctxWith({}, { agentId: 'a-1' }))).toBe(false);
        expect(isErpPerson(ctxWith({}, { actorType: 'JOB' } as Partial<RequestContext>))).toBe(false);
    });

    it('assertErpPerson refuses a key holding the key by ERP_PERSON_REQUIRED', async () => {
        await expect(
            assertErpPerson(ctxWith({ filings_manage: true }, { apiKeyId: 'k-1' }), 'filings_manage'),
        ).rejects.toMatchObject({ status: 403 });
        expect(appendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({ detailsJson: expect.objectContaining({ reason: 'ERP_PERSON_REQUIRED' }) }),
        );
    });
});

describe('helpers', () => {
    it('bounds ids, pages and command ids', () => {
        expect(isErpRecordId('c-1')).toBe(true);
        expect(isErpRecordId('')).toBe(false);
        expect(isErpRecordId('x'.repeat(65))).toBe(false);
        expect(erpPageSize(undefined)).toBe(ERP_PAGE_DEFAULT);
        expect(erpPageSize(0)).toBe(1);
        expect(erpPageSize(10_000)).toBe(ERP_PAGE_MAX);
        expect(() => assertErpCommandId('short')).toThrow();
        expect(assertErpCommandId('cmd-12345')).toBe('cmd-12345');
    });

    it('a stale version carries the latest record and its reason', () => {
        const err = erpStaleVersion('customer', { id: 'c-1', version: 3 });
        expect(err.details).toMatchObject({ reason: 'ERP_STALE_VERSION', latest: { version: 3 } });
    });

    it('a fingerprint ignores key order and changes with any value', () => {
        expect(erpFingerprint({ a: 1, b: 2 })).toBe(erpFingerprint({ b: 2, a: 1 }));
        expect(erpFingerprint({ a: 1 })).not.toBe(erpFingerprint({ a: 2 }));
    });
});

describe('normalize', () => {
    it('keys a name without Latin accents, keeping Cyrillic', () => {
        expect(erpNameKey('  Café  Ltd ')).toBe('cafe ltd');
        expect(erpNameKey('Ёлка ООД')).toBe('ёлка оод');
        expect(erpNameKey(null)).toBe('');
    });

    it('accepts only well-formed codes and amounts', () => {
        expect(erpCountryCode(' bg ')).toBe('BG');
        expect(erpCountryCode('BGR')).toBeNull();
        expect(erpCurrency('eur')).toBe('EUR');
        expect(erpCurrency('E')).toBeNull();
        expect(erpDecimal('12,50')).toBe('12.50');
        expect(erpDecimal('1e3')).toBeNull();
        expect(erpDecimal('-1')).toBeNull();
    });

    it('strips a repeated country prefix from a registration number', () => {
        expect(erpRegistrationNumber('BG 123 456 789', 'BG')).toBe('123456789');
        expect(erpRegistrationNumber('123456789', 'BG')).toBe('123456789');
        expect(erpRegistrationNumber('--', 'BG')).toBeNull();
    });

    it('reads a percentage as basis points, refusing more than two decimals or over 100', () => {
        expect(erpPercentToBp('20')).toBe(2000);
        expect(erpPercentToBp('20.5')).toBe(2050);
        expect(erpPercentToBp('9.125')).toBeNull();
        expect(erpPercentToBp('100.01')).toBeNull();
    });
});
