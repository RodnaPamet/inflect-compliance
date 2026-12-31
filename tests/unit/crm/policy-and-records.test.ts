/**
 * CRM's policy and shared record helpers (Inflect Business P03.1a), without a
 * database: who may work a lead, who may own a record, which refusals are
 * recorded, and how a name, an address or a phone number is stored.
 */
const appendAuditEntry = jest.fn().mockResolvedValue(undefined);
jest.mock('@/lib/audit', () =>
    strictMock('@/lib/audit', jest.requireActual('@/lib/audit'), {
        appendAuditEntry: (...a: unknown[]) => appendAuditEntry(...a),
    }),
);
const assertTenantHoldsModule = jest.fn().mockResolvedValue(undefined);
const peopleWithoutSeatInTx = jest.fn().mockResolvedValue(new Set());
jest.mock('@/lib/server/module-grants.server', () => ({
    assertTenantHoldsModule: (...a: unknown[]) => assertTenantHoldsModule(...a),
    peopleWithoutSeatInTx: (...a: unknown[]) => peopleWithoutSeatInTx(...a),
}));

import { makeRequestContext } from '../../helpers/make-context';
import { strictMock } from '../../helpers/strict-mock';
import type { RequestContext } from '@/app-layer/types';
import { hashForLookup } from '@/lib/security/encryption';
import {
    assertCrm,
    assertMayEditRecord,
    assertMayPlaceRecord,
    assertMayWorkLead,
    holdsCrmKey,
    mayPlaceRecord,
    maySwitchRecordVisibility,
    mayWorkLead,
    resolveRecordOwner,
    visibleLeadWhere,
    visibleRecordWhere,
} from '@/app-layer/usecases/crm/policy';
import {
    CRM_NAME_MAX,
    CRM_PAGE_MAX,
    CRM_TEXT_MAX,
    crmEmail,
    crmName,
    crmPhone,
    crmText,
    isUniqueViolation,
    pageSize,
    staleVersion,
} from '@/app-layer/usecases/crm/records';
import type { PrismaTx } from '@/lib/db-context';

type CrmBag = Record<'view' | 'leads_manage' | 'accounts_manage' | 'team_manage' | 'import' | 'forms_manage' | 'deals_manage' | 'quotes_approve' | 'finance_review' | 'mail_review' | 'campaigns_manage' | 'campaigns_approve' | 'fulfilment', boolean>;

function ctxWith(crm: Partial<CrmBag>, userId = 'u-seller'): RequestContext {
    const base = makeRequestContext('EDITOR', { userId, tenantId: 't-1' });
    const full: CrmBag = {
        view: false, leads_manage: false, accounts_manage: false, team_manage: false, import: false, forms_manage: false, deals_manage: false, quotes_approve: false, finance_review: false, mail_review: false, campaigns_manage: false, campaigns_approve: false, fulfilment: false,
        ...crm,
    };
    return { ...base, appPermissions: { ...base.appPermissions, crm: full } } as RequestContext;
}

beforeEach(() => {
    appendAuditEntry.mockClear();
    assertTenantHoldsModule.mockClear();
});

describe('CRM policy', () => {
    it('asks the module gate first, then the key, and records a refusal', async () => {
        const seller = ctxWith({ view: true, leads_manage: true });
        await expect(assertCrm(seller, 'leads_manage')).resolves.toBeUndefined();
        expect(assertTenantHoldsModule).toHaveBeenCalledWith(seller, 'CRM');

        await expect(assertCrm(seller, 'import', 'CrmLead', 'l-1')).rejects.toMatchObject({
            details: { reason: 'CRM_IMPORT_REQUIRED' },
        });
        expect(appendAuditEntry).toHaveBeenCalledWith(
            expect.objectContaining({ action: 'AUTHZ_DENIED', entity: 'CrmLead', entityId: 'l-1' }),
        );
    });

    it('a module gate refusal stops before the key is read', async () => {
        assertTenantHoldsModule.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { details: { reason: 'MODULE_NOT_GRANTED' } }));
        await expect(assertCrm(ctxWith({ view: true }), 'view')).rejects.toMatchObject({
            details: { reason: 'MODULE_NOT_GRANTED' },
        });
        expect(appendAuditEntry).not.toHaveBeenCalled();
    });

    it('a private record is its owner\'s; a team record is everybody\'s', () => {
        expect(visibleRecordWhere(ctxWith({ view: true }, 'u-a'))).toEqual({
            OR: [{ visibility: 'TEAM' }, { visibility: 'PRIVATE', ownerUserId: 'u-a' }],
        });
    });

    it('a manager sees and works every lead; a seller only their own', () => {
        const manager = ctxWith({ view: true, leads_manage: true, team_manage: true }, 'u-m');
        const seller = ctxWith({ view: true, leads_manage: true }, 'u-s');
        const reader = ctxWith({ view: true }, 'u-r');
        expect(visibleLeadWhere(manager)).toEqual({});
        expect(visibleLeadWhere(seller)).toEqual({ ownerUserId: 'u-s' });
        expect(mayWorkLead(manager, { ownerUserId: null })).toBe(true);
        expect(mayWorkLead(seller, { ownerUserId: 'u-s' })).toBe(true);
        expect(mayWorkLead(seller, { ownerUserId: 'u-other' })).toBe(false);
        expect(mayWorkLead(seller, { ownerUserId: null })).toBe(false);
        expect(mayWorkLead(reader, { ownerUserId: 'u-r' })).toBe(false);
        expect(holdsCrmKey(reader, 'leads_manage')).toBe(false);
    });

    it('refuses working another seller\'s lead and changing another person\'s private record, recorded', async () => {
        const seller = ctxWith({ view: true, leads_manage: true }, 'u-s');
        await expect(assertMayWorkLead(seller, { id: 'l-9', ownerUserId: 'u-other' })).rejects.toMatchObject({
            details: { reason: 'CRM_LEAD_NOT_YOURS' },
        });
        await expect(
            assertMayEditRecord(seller, 'CrmAccount', { id: 'a-1', visibility: 'PRIVATE', ownerUserId: 'u-other' }),
        ).rejects.toMatchObject({ details: { reason: 'CRM_PRIVATE_RECORD' } });
        await expect(
            assertMayEditRecord(seller, 'CrmAccount', { id: 'a-2', visibility: 'TEAM', ownerUserId: 'u-other' }),
        ).resolves.toBeUndefined();
        expect(appendAuditEntry).toHaveBeenCalledTimes(2);
    });

    describe('who owns a record', () => {
        const member = (active: boolean) =>
            ({ tenantMembership: { findFirst: jest.fn().mockResolvedValue(active ? { id: 'm' } : null) } }) as unknown as PrismaTx;

        it('is the caller by default, and a private record is always the caller\'s', async () => {
            const seller = ctxWith({ view: true, accounts_manage: true }, 'u-s');
            await expect(resolveRecordOwner(member(true), seller, 'CrmAccount', 'new', undefined, 'TEAM')).resolves.toBe('u-s');
            await expect(resolveRecordOwner(member(true), seller, 'CrmAccount', 'new', 'u-s', 'PRIVATE')).resolves.toBe('u-s');
            await expect(
                resolveRecordOwner(member(true), seller, 'CrmAccount', 'new', 'u-other', 'PRIVATE'),
            ).rejects.toMatchObject({ details: { reason: 'CRM_PRIVATE_OWNER_SELF' } });
        });

        it('naming someone else takes a manager, and an active member', async () => {
            const seller = ctxWith({ view: true, accounts_manage: true }, 'u-s');
            await expect(
                resolveRecordOwner(member(true), seller, 'CrmAccount', 'a-1', 'u-other', 'TEAM'),
            ).rejects.toMatchObject({ details: { reason: 'CRM_TEAM_MANAGE_REQUIRED' } });
            expect(appendAuditEntry).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTHZ_DENIED' }));

            const manager = ctxWith({ view: true, accounts_manage: true, team_manage: true }, 'u-m');
            await expect(resolveRecordOwner(member(true), manager, 'CrmAccount', 'a-1', 'u-other', 'TEAM')).resolves.toBe('u-other');
            await expect(
                resolveRecordOwner(member(false), manager, 'CrmAccount', 'a-1', 'u-gone', 'TEAM'),
            ).rejects.toMatchObject({ details: { reason: 'CRM_OWNER_NOT_MEMBER' } });
        });

        it('where CRM is sold by the seat, somebody else with a seat', async () => {
            const manager = ctxWith({ view: true, accounts_manage: true, team_manage: true }, 'u-m');
            peopleWithoutSeatInTx.mockResolvedValueOnce(new Set(['u-other']));
            await expect(
                resolveRecordOwner(member(true), manager, 'CrmAccount', 'a-1', 'u-other', 'TEAM'),
            ).rejects.toMatchObject({ details: { reason: 'CRM_PERSON_WITHOUT_SEAT' } });
        });
    });
});

describe('CRM record helpers', () => {
    it('bounds a page', () => {
        expect(pageSize(undefined)).toBe(50);
        expect(pageSize(0)).toBe(50);
        expect(pageSize(3.7)).toBe(3);
        expect(pageSize(10_000)).toBe(CRM_PAGE_MAX);
    });

    it('keeps text as plain text, trimmed and bounded', () => {
        expect(crmText('  <b>Call</b> back <script>x()</script> ')).not.toMatch(/<|script/);
        expect(crmText('   ')).toBeNull();
        expect(crmText(null)).toBeNull();
        expect(() => crmText('x'.repeat(CRM_TEXT_MAX + 1))).toThrow(/too long/);
    });

    it('keeps a name on one line, bounded', () => {
        expect(crmName('  Иван \n  Петров ')).toBe('Иван Петров');
        expect(crmName('')).toBeNull();
        expect(() => crmName('я'.repeat(CRM_NAME_MAX + 1))).toThrow(/too long/);
    });

    it('stores an address with its hash in CRM\'s own domain, and refuses one that is not an address', () => {
        const stored = crmEmail(' Sales@Example.TEST ');
        expect(stored.emailAddress).toBe('sales@example.test');
        expect(stored.emailHash).toBe(hashForLookup('crm:email:sales@example.test'));
        expect(stored.emailHash).not.toBe(hashForLookup('sales@example.test'));
        expect(crmEmail('  ')).toEqual({ emailAddress: null, emailHash: null });
        expect(() => crmEmail('not an address')).toThrow(/not valid/);
    });

    it('stores a phone number with its hash, and refuses one that is not a number', () => {
        const stored = crmPhone('+359 88 123 4567');
        expect(stored.phoneNumber).toBe('+359 88 123 4567');
        expect(stored.phoneHash).toMatch(/\S/);
        expect(crmPhone(undefined)).toEqual({ phoneNumber: null, phoneHash: null });
        expect(() => crmPhone('call me')).toThrow(/not valid/);
    });

    it('says a record moved, and recognises a unique violation', () => {
        expect(staleVersion('CrmLead', 4)).toMatchObject({ details: { reason: 'CRM_STALE_VERSION', currentVersion: 4 } });
        expect(isUniqueViolation({ code: 'P2002' })).toBe(true);
        expect(isUniqueViolation(new Error('x'))).toBe(false);
        expect(isUniqueViolation(null)).toBe(false);
    });
});

describe('who decides who sees a record, and who owns it', () => {
    const seller = ctxWith({ view: true, accounts_manage: true });
    const manager = ctxWith({ view: true, accounts_manage: true, team_manage: true }, 'u-manager');
    const cases: Array<[string, { visibility: string; ownerUserId: string | null }, [boolean, boolean], [boolean, boolean]]> = [
        // record, [may the seller place it, may the seller switch it on screen], the same for the manager
        ['the seller’s team record', { visibility: 'TEAM', ownerUserId: 'u-seller' }, [true, true], [true, false]],
        ['a colleague’s team record', { visibility: 'TEAM', ownerUserId: 'u-other' }, [false, false], [true, false]],
        ['a team record nobody owns', { visibility: 'TEAM', ownerUserId: null }, [false, false], [true, true]],
        ['the seller’s private record', { visibility: 'PRIVATE', ownerUserId: 'u-seller' }, [true, true], [false, false]],
    ];

    it.each(cases)('%s', (_name, record, forSeller, forManager) => {
        expect([mayPlaceRecord(seller, record), maySwitchRecordVisibility(seller, record)]).toEqual(forSeller);
        expect([mayPlaceRecord(manager, record), maySwitchRecordVisibility(manager, record)]).toEqual(forManager);
    });

    it('an owner without the key to change accounts is offered nothing', () => {
        expect(maySwitchRecordVisibility(ctxWith({ view: true }), { visibility: 'TEAM', ownerUserId: 'u-seller' })).toBe(false);
    });

    it('records a refusal', async () => {
        await expect(
            assertMayPlaceRecord(seller, 'CrmAccount', { id: 'a-1', visibility: 'TEAM', ownerUserId: 'u-other' }),
        ).rejects.toMatchObject({ status: 403, details: { reason: 'CRM_RECORD_NOT_YOURS' } });
        expect(appendAuditEntry).toHaveBeenCalledWith(expect.objectContaining({ action: 'AUTHZ_DENIED', entity: 'CrmAccount', entityId: 'a-1' }));
        await assertMayPlaceRecord(manager, 'CrmAccount', { id: 'a-1', visibility: 'TEAM', ownerUserId: 'u-other' });
        expect(appendAuditEntry).toHaveBeenCalledTimes(1);
    });
});
