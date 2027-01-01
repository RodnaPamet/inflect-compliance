/**
 * P14.2b — ERP'S НАП FILING REGISTER AND AUTHORITIES (Inflect Business),
 * against the real database with row-level security live.
 *
 * What the part carries: an authority is requested by one person and
 * activated by another with a one-time code kept only as a hash; it names a
 * vault reference, never a secret, and lasts at most 365 days; a filing is
 * handed off only through the portal (direct submission stays off, U17) and
 * only under an authority live today for the service and the taxpayer; an
 * expired or revoked authority blocks the handoff, here and in the database;
 * a VAT or VIES filing also needs its approved package and НАП's decision,
 * and is never waved away while it is due (P17);
 * nothing is deleted; another workspace sees nothing.
 */
import { PrismaClient, Role } from '@prisma/client';
import { randomUUID } from 'crypto';
import { prismaTestClient } from '../helpers/db';
import { erpCutoverTables, openErpAreas } from '../helpers/erp-cutover-fixture';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { hashForLookup } from '@/lib/security/encryption';
import { resolveTenantContext } from '@/lib/tenant-context';
import { runInTenantContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { napToday } from '@/lib/erp/nap-authority';
import { createErpBook, decideErpAccountingPolicy, draftErpAccountingPolicy, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { decideErpTaxSource } from '@/app-layer/usecases/erp/tax-entries';
import { saveErpTaxFiler } from '@/app-layer/usecases/erp/tax-rules';
import { FILER } from '../helpers/erp-tax-fixture';
import {
    activateNapAuthority,
    createErpFiling,
    handOffErpFiling,
    listErpFilings,
    listNapAuthorities,
    recordErpFilingOutcome,
    recordNapAuthorityCheck,
    requestNapAuthority,
    revokeNapAuthority,
} from '@/app-layer/usecases/erp/filings';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);

const SUITE = randomUUID().slice(0, 8);
const ORG_A = `erpf-a-${SUITE}`;
const ORG_B = `erpf-b-${SUITE}`;
const ORG_C = `erpf-c-${SUITE}`;
/** Holds ERP only (no CRM). */
const T1 = `erpf-t1-${SUITE}`;
/** Another organization's ERP workspace. */
const T2 = `erpf-t2-${SUITE}`;
/** Flagged, but its organization holds no grant: ERP is off. */
const T3 = `erpf-t3-${SUITE}`;
const TENANTS = [T1, T2, T3];
const ORGS = [ORG_A, ORG_B, ORG_C];

const saved = process.env.MODULE_PREVIEW_ERP_TENANTS;
const orgId: Record<string, string> = {};
const user: Record<'owner' | 'admin' | 'clerk' | 'reader' | 'owner2' | 'owner3', string> = {
    owner: '', admin: '', clerk: '', reader: '', owner2: '', owner3: '',
};

async function ctxOf(tenantId: string, userId: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, userId);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId,
        tenantId: t.tenant.id,
        tenantSlug: t.tenant.slug,
        role: t.role,
        membershipRole: t.membership.role,
        permissions: t.permissions,
        appPermissions: t.appPermissions,
        heldModules: t.heldModules,
    });
}

async function reasonOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string } };
        return e.details?.reason ?? `status-${e.status ?? 'none'}`;
    }
    return 'resolved';
}




const DAY = 86_400_000;
function dayOffset(n: number): string {
    return new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
}
const TAXPAYER = '123456789';

beforeAll(async () => {
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const slug of ORGS) {
        orgId[slug] = (await prisma.organization.create({ data: { name: slug, slug } })).id;
    }
    await prisma.organizationModuleGrant.createMany({
        data: [
            { organizationId: orgId[ORG_A], module: 'ERP' },
            { organizationId: orgId[ORG_B], module: 'ERP' },
        ],
    });
    const orgOf: Record<string, string> = { [T1]: ORG_A, [T2]: ORG_B, [T3]: ORG_C };
    for (const t of TENANTS) {
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgId[orgOf[t]] } });
    }
    for (const k of Object.keys(user) as (keyof typeof user)[]) {
        const email = `erpf-${k}-${SUITE}@example.test`;
        user[k] = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `ERP ${k}` } })).id;
    }
    await prisma.tenantMembership.createMany({
        data: [
            { tenantId: T1, userId: user.owner, role: Role.OWNER },
            { tenantId: T1, userId: user.admin, role: Role.ADMIN },
            { tenantId: T1, userId: user.clerk, role: Role.EDITOR },
            { tenantId: T1, userId: user.reader, role: Role.READER },
            { tenantId: T2, userId: user.owner2, role: Role.OWNER },
            { tenantId: T3, userId: user.owner3, role: Role.OWNER },
        ],
    });
});

afterAll(async () => {
    if (saved === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = saved;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.erpFilingObligation.deleteMany(inTenants);
    await prisma.erpNapAuthority.deleteMany(inTenants);
    await prisma.erpTaxEntry.deleteMany(inTenants);
    await prisma.erpTaxFilerProfile.deleteMany(inTenants);
    await prisma.erpAccountingPolicy.deleteMany(inTenants);
    await prisma.erpFiscalPeriod.deleteMany(inTenants);
    for (const table of erpCutoverTables(prisma)) await table(inTenants);
    await prisma.erpBook.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgId) } } });
    const userIds = Object.values(user);
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

function authorityInput(over: Partial<Parameters<typeof requestNapAuthority>[1]> = {}) {
    return {
        taxpayerId: TAXPAYER,
        representativeRef: 'MANDATE-2026/17',
        services: ['VAT_RETURN' as const, 'SAF_T' as const, 'SOCIAL_INSURANCE_DECLARATION' as const],
        credentialKind: 'KEP' as const, secretRef: 'vault://hsm-1/nap/signer',
        delegationEvidenceRef: 'DOC-2026-0042',
        validFrom: dayOffset(-1),
        validTo: dayOffset(300),
        ...over,
    };
}

async function activeAuthority(over: Partial<Parameters<typeof requestNapAuthority>[1]> = {}) {
    const owner = await ctxOf(T1, user.owner);
    const admin = await ctxOf(T1, user.admin);
    const r = await requestNapAuthority(owner, authorityInput(over));
    return activateNapAuthority(admin, r.authority.id, { activationCode: r.activationCode, expectedVersion: 1 });
}

let bookSeq = 0;
async function bookOf(taxpayerId = TAXPAYER) {
    bookSeq += 1;
    const owner = await ctxOf(T1, user.owner);
    const { id } = await createErpBook(owner, { code: `F${bookSeq}`, entityLabel: 'Filing entity', taxpayerId, openingPeriod: '2026-11' });
    await openErpAreas(prisma, { tenantId: T1, bookId: id, ownerUserId: user.owner, controllerUserId: user.admin });
    return id;
}

describe('НАП authorities', () => {
    it('separates who requests from who activates, and spends the code once', async () => {
        const owner = await ctxOf(T1, user.owner);
        const admin = await ctxOf(T1, user.admin);
        const clerk = await ctxOf(T1, user.clerk);
        const reader = await ctxOf(T1, user.reader);

        expect(await reasonOf(requestNapAuthority(clerk, authorityInput()))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        const r = await requestNapAuthority(owner, authorityInput());
        expect(r.activationCode).toMatch(/^nac_/);
        expect(r.authority.state).toBe('REQUESTED');
        const stored = await prisma.erpNapAuthority.findUniqueOrThrow({ where: { id: r.authority.id } });
        expect(stored.activationCodeHash).toMatch(/^[0-9a-f]{64}$/);
        expect(JSON.stringify(stored)).not.toContain(r.activationCode);
        expect(JSON.stringify(r.authority)).not.toContain('activationCodeHash');

        expect(await reasonOf(activateNapAuthority(owner, r.authority.id, { activationCode: r.activationCode, expectedVersion: 1 })))
            .toBe('ERP_NAP_AUTHORITY_SAME_PERSON');
        expect(await reasonOf(activateNapAuthority(admin, r.authority.id, { activationCode: 'nac_wrong', expectedVersion: 1 })))
            .toBe('ERP_NAP_ACTIVATION_CODE_INVALID');
        const active = await activateNapAuthority(admin, r.authority.id, { activationCode: r.activationCode, expectedVersion: 1 });
        expect(active.state).toBe('ACTIVE');
        const after = await prisma.erpNapAuthority.findUniqueOrThrow({ where: { id: r.authority.id } });
        expect(after.activationCodeHash).toBeNull();
        expect(await reasonOf(activateNapAuthority(admin, r.authority.id, { activationCode: r.activationCode, expectedVersion: 2 })))
            .toBe('ERP_NAP_AUTHORITY_NOT_REQUESTED');

        // A code past its day is refused, though the authority is still waiting.
        const old = await requestNapAuthority(owner, authorityInput(), new Date(Date.now() - 2 * DAY));
        expect(await reasonOf(activateNapAuthority(admin, old.authority.id, { activationCode: old.activationCode, expectedVersion: 1 })))
            .toBe('ERP_NAP_ACTIVATION_CODE_INVALID');

        // The reader sees authorities but changes nothing.
        expect((await listNapAuthorities(reader)).map((a) => a.id)).toEqual(expect.arrayContaining([r.authority.id]));
        expect(await reasonOf(recordNapAuthorityCheck(reader, r.authority.id, { outcome: 'OK' }))).toBe('ERP_FILINGS_MANAGE_REQUIRED');
        const checked = await recordNapAuthorityCheck(owner, r.authority.id, { outcome: 'OK' });
        expect(checked.lastCheckOutcome).toBe('OK');
    });

    it('refuses a secret, a long mandate and a bad reference', async () => {
        const owner = await ctxOf(T1, user.owner);
        const pem = ['-----BEGIN', 'PRIVATE KEY-----'].join(' ');
        const pin = ['PIN', '=', '482913'].join('');
        expect(await reasonOf(requestNapAuthority(owner, authorityInput({ secretRef: pem })))).toBe('ERP_SECRET_REFUSED');
        expect(await reasonOf(requestNapAuthority(owner, authorityInput({ representativeRef: pin })))).toBe('ERP_SECRET_REFUSED');
        expect(await reasonOf(requestNapAuthority(owner, authorityInput({ secretRef: 'https://vault.example/x' })))).toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(requestNapAuthority(owner, authorityInput({ validFrom: dayOffset(0), validTo: dayOffset(366) }))))
            .toBe('ERP_NAP_AUTHORITY_TOO_LONG');
        expect(await reasonOf(requestNapAuthority(owner, authorityInput({ validFrom: dayOffset(-30), validTo: dayOffset(-1) }))))
            .toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(requestNapAuthority(owner, authorityInput({ taxpayerId: '12' })))).toBe('ERP_FIELD_INVALID');
        // The database holds the same limits for any writer.
        await expect(prisma.erpNapAuthority.create({
            data: {
                tenantId: T1, taxpayerId: TAXPAYER, representativeRef: 'X', services: ['VAT_RETURN'], credentialKind: 'KEP', secretRef: 'vault://a/b',
                delegationEvidenceRef: 'D', validFrom: new Date('2026-01-01'), validTo: new Date('2027-02-01'), requestedByUserId: user.owner,
            },
        })).rejects.toThrow(/ErpNapAuthority_shape/);
        await expect(prisma.erpNapAuthority.create({
            data: {
                tenantId: T1, taxpayerId: TAXPAYER, representativeRef: 'X', services: ['VAT_RETURN'], credentialKind: 'KEP', secretRef: 'plain-secret',
                delegationEvidenceRef: 'D', validFrom: new Date('2026-01-01'), validTo: new Date('2026-06-01'), requestedByUserId: user.owner,
            },
        })).rejects.toThrow(/ErpNapAuthority_shape/);
    });
});

describe('the filing register', () => {
    it('hands off only through the portal and only under a live authority for the service and taxpayer', async () => {
        const owner = await ctxOf(T1, user.owner);
        const clerk = await ctxOf(T1, user.clerk);
        const bookId = await bookOf();
        const otherBook = await bookOf('987654321');

        const vat = await createErpFiling(owner, { bookId, service: 'VAT_RETURN', periodLabel: '2026-11', deadline: '2026-12-14' });
        expect(vat.replayed).toBe(false);
        expect(vat.channel).toBe('PORTAL_HANDOFF');
        const again = await createErpFiling(owner, { bookId, service: 'VAT_RETURN', periodLabel: '2026-11', deadline: '2026-12-14' });
        expect(again).toMatchObject({ id: vat.id, replayed: true });
        expect(await reasonOf(createErpFiling(owner, { bookId, service: 'VAT_RETURN', periodLabel: '2026-10', deadline: '2026-11-14', channel: 'NAP_DIRECT' })))
            .toBe('ERP_FILING_CHANNEL_NOT_VERIFIED');
        expect(await reasonOf(createErpFiling(owner, { bookId, service: 'CIT_ANNUAL_RETURN', periodLabel: '2026-11', deadline: '2027-06-30' })))
            .toBe('ERP_FIELD_INVALID');
        expect(await reasonOf(createErpFiling(clerk, { bookId, service: 'SAF_T', periodLabel: '2026-11', deadline: '2026-12-31' })))
            .toBe('ERP_FILINGS_MANAGE_REQUIRED');

        // A requested authority is not live.
        const pending = await requestNapAuthority(owner, authorityInput());
        expect(await reasonOf(handOffErpFiling(owner, vat.id, { authorityId: pending.authority.id, expectedVersion: 1 })))
            .toBe('ERP_NAP_AUTHORITY_REQUESTED');

        const live = await activeAuthority();
        const vies = await createErpFiling(owner, { bookId, service: 'VIES_RETURN', periodLabel: '2026-11', deadline: '2026-12-14' });
        expect(await reasonOf(handOffErpFiling(owner, vies.id, { authorityId: live.id, expectedVersion: 1 }))).toBe('ERP_NAP_AUTHORITY_SERVICE');
        const foreign = await createErpFiling(owner, { bookId: otherBook, service: 'VAT_RETURN', periodLabel: '2026-11', deadline: '2026-12-14' });
        expect(await reasonOf(handOffErpFiling(owner, foreign.id, { authorityId: live.id, expectedVersion: 1 }))).toBe('ERP_NAP_AUTHORITY_TAXPAYER');

        // Expiry is read, not swept: the day after validTo the same authority refuses.
        const tooLate = new Date(Date.now() + 302 * DAY);
        expect(await reasonOf(handOffErpFiling(owner, vat.id, { authorityId: live.id, expectedVersion: 1 }, tooLate)))
            .toBe('ERP_NAP_AUTHORITY_EXPIRED');

        const social = await createErpFiling(owner, { bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2026-11', deadline: '2026-12-25' });
        const handed = await handOffErpFiling(owner, social.id, { authorityId: live.id, expectedVersion: 1 });
        expect(handed).toMatchObject({ status: 'HANDED_OFF', authorityId: live.id, handedOffByUserId: user.owner, version: 2 });
        const replay = await handOffErpFiling(owner, social.id, { authorityId: live.id, expectedVersion: 1 });
        expect(replay).toMatchObject({ id: social.id, replayed: true });
        expect(await reasonOf(recordErpFilingOutcome(owner, social.id, { outcome: 'FILED', filedOn: '2026-12-10', expectedVersion: 2 })))
            .toBe('ERP_FIELD_INVALID');
        const filed = await recordErpFilingOutcome(owner, social.id, { outcome: 'FILED', filingReference: 'НАП-2026-000123', filedOn: '2026-12-10', expectedVersion: 2 });
        expect(filed).toMatchObject({ status: 'FILED', filingReference: 'НАП-2026-000123', filedOn: '2026-12-10', version: 3 });
        const open = await createErpFiling(owner, { bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2026-12', deadline: '2027-01-25' });
        expect(await reasonOf(recordErpFilingOutcome(owner, open.id, { outcome: 'FILED', filingReference: 'X-1', filedOn: '2026-12-10', expectedVersion: 1 })))
            .toBe('ERP_FILING_STATE');
        const waived = await recordErpFilingOutcome(owner, open.id, { outcome: 'NOT_REQUIRED', expectedVersion: 1 });
        expect(waived.status).toBe('NOT_REQUIRED');

        // A revoked authority blocks every handoff from that moment.
        const later = await createErpFiling(owner, { bookId, service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2027-01', deadline: '2027-02-25' });
        const revoked = await revokeNapAuthority(owner, live.id, { revocationCode: 'SECRET_COMPROMISED', expectedVersion: live.version });
        expect(revoked.state).toBe('REVOKED');
        expect(await reasonOf(handOffErpFiling(owner, later.id, { authorityId: live.id, expectedVersion: 1 }))).toBe('ERP_NAP_AUTHORITY_REVOKED');
        // A second revocation replays the first, its code unchanged.
        expect(await revokeNapAuthority(owner, live.id, { revocationCode: 'OTHER', expectedVersion: revoked.version }))
            .toMatchObject({ replayed: true, revocationCode: 'SECRET_COMPROMISED' });

        // The database refuses the same, whatever the writer.
        await expect(prisma.erpFilingObligation.update({
            where: { id: later.id }, data: { status: 'HANDED_OFF', authorityId: live.id, handedOffAt: new Date(), handedOffByUserId: user.owner, version: 2 },
        })).rejects.toThrow(/ERP_NAP_AUTHORITY_NOT_LIVE/);
        await expect(prisma.erpNapAuthority.update({ where: { id: live.id }, data: { status: 'ACTIVE' } })).rejects.toThrow(/ERP_NAP_AUTHORITY_FIXED/);
        await expect(prisma.erpNapAuthority.update({ where: { id: pending.authority.id }, data: { validTo: new Date(Date.now() + 360 * DAY) } }))
            .rejects.toThrow(/ERP_NAP_AUTHORITY_FIXED/);
        await expect(prisma.erpFilingObligation.update({ where: { id: social.id }, data: { status: 'OPEN' } })).rejects.toThrow(/ERP_FILING_FIXED/);
        await expect(prisma.erpFilingObligation.update({ where: { id: later.id }, data: { periodLabel: '2026-10' } })).rejects.toThrow(/ERP_FILING_FIXED/);
        await expect(runInTenantContext(owner, (db) => db.erpFilingObligation.deleteMany({ where: { id: vat.id } }))).rejects.toThrow(/permission denied/);
        await expect(runInTenantContext(owner, (db) => db.erpNapAuthority.deleteMany({ where: { id: live.id } }))).rejects.toThrow(/permission denied/);
    });

    it('hands a VAT or VIES return off only with its approved package, and only НАП\'s decision closes it', async () => {
        const owner = await ctxOf(T1, user.owner);
        const bookId = await bookOf();
        const live = await activeAuthority({ services: ['VAT_RETURN', 'VIES_RETURN'] });
        for (const service of ['VAT_RETURN', 'VIES_RETURN'] as const) {
            const filing = await createErpFiling(owner, { bookId, service, periodLabel: '2026-11', deadline: '2026-12-14' });
            expect(await reasonOf(handOffErpFiling(owner, filing.id, { authorityId: live.id, expectedVersion: 1 }))).toBe('ERP_FILING_NEEDS_APPROVED_PACKAGE');
            expect(await prisma.erpFilingObligation.findUniqueOrThrow({ where: { id: filing.id } })).toMatchObject({ status: 'OPEN', version: 1, authorityId: null });

            // A return handed off before packages existed is not closed by its number either.
            await prisma.erpFilingObligation.update({
                where: { id: filing.id }, data: { status: 'HANDED_OFF', authorityId: live.id, handedOffAt: new Date(), handedOffByUserId: user.owner, version: 2 },
            });
            const filed = { outcome: 'FILED' as const, filingReference: '22001-1', filedOn: '2026-12-10', expectedVersion: 2 };
            expect(await reasonOf(recordErpFilingOutcome(owner, filing.id, filed))).toBe('ERP_FILING_NEEDS_PROCESSING_DECISION');
            await expect(prisma.erpFilingObligation.update({
                where: { id: filing.id },
                data: { status: 'FILED', filingReference: '22001-1', filedOn: new Date('2026-12-10'), recordedByUserId: user.owner, version: 3 },
            })).rejects.toThrow(/ERP_FILING_NEEDS_PROCESSING_DECISION/);
        }
    });

    it('marks a VAT or VIES return not required only where none is due', async () => {
        const owner = await ctxOf(T1, user.owner);
        const waive = async (bookId: string, service: 'VAT_RETURN' | 'VIES_RETURN', periodLabel = '2026-11') => {
            const filing = await createErpFiling(owner, { bookId, service, periodLabel, deadline: '2027-01-14' });
            return recordErpFilingOutcome(owner, filing.id, { outcome: 'NOT_REQUIRED', expectedVersion: 1 });
        };
        // Not registered for VAT: neither return is due.
        const plain = await bookOf();
        expect(await waive(plain, 'VAT_RETURN')).toMatchObject({ status: 'NOT_REQUIRED', version: 2 });
        expect(await waive(plain, 'VIES_RETURN')).toMatchObject({ status: 'NOT_REQUIRED', version: 2 });

        const registered = (await createErpBook(owner, {
            code: 'FVAT', entityLabel: 'Registered entity', taxpayerId: TAXPAYER, vatNumber: `BG${TAXPAYER}`, openingPeriod: '2026-11',
        })).id;
        const draft = await draftErpAccountingPolicy(await ctxOf(T1, user.clerk), registered, {
            effectiveFrom: '2026-11-01', vatStatus: 'REGISTERED', documentSeries: [{ documentKind: 'INVOICE', prefix: '', nextNumber: 1 }],
        });
        await decideErpAccountingPolicy(owner, draft.id, { decision: 'APPROVE', contentHash: draft.contentHash });
        expect(await reasonOf(waive(registered, 'VAT_RETURN'))).toBe('ERP_FILING_REQUIRED');
        const clerk = await ctxOf(T1, user.clerk);
        await saveErpTaxFiler(clerk, { bookId: registered, expectedRevision: 0, filer: FILER });
        // A month with no supply for VIES has no statement.
        expect(await waive(registered, 'VIES_RETURN')).toMatchObject({ status: 'NOT_REQUIRED', version: 2 });

        // A service to a German company belongs in the statement, so it is due.
        await openErpFiscalPeriod(clerk, registered, { periodCode: '2026-12' });
        await decideErpTaxSource(clerk, {
            bookId: registered, commandId: `f-${SUITE}`, sourceKind: 'MANUAL', decision: 'INCLUDE', evidenceCodes: ['CONTRACT'], supportRef: 'C-1', numberProofRef: 'VIES 1',
            manual: {
                register: 'SALES', documentCode: '01', documentNumber: '0000000001', documentDay: '2026-12-01', taxPointDay: '2026-12-01',
                counterparty: { vatNumber: 'DE123456789', legalName: 'Kunde GmbH', countryCode: 'DE' }, lines: [{ taxCode: 'OUT_EU_SERVICE', baseMinor: 10000, vatMinor: 0 }],
            },
        });
        expect(await reasonOf(waive(registered, 'VIES_RETURN', '2026-12'))).toBe('ERP_FILING_REQUIRED');
    });

    it('judges an authority on the Bulgarian day in every database guard that reads one', async () => {
        const [{ today }] = await prisma.$queryRaw<{ today: Date }[]>`SELECT erp_nap_today() AS today`;
        expect(today.toISOString().slice(0, 10)).toBe(napToday(new Date()));
        // A guard replaced by a later migration must keep asking `erp_nap_today()`.
        const guards = await prisma.$queryRaw<{ proname: string; body: string }[]>`
            SELECT proname::text, prosrc AS body FROM pg_proc
             WHERE pronamespace = 'public'::regnamespace AND prosrc LIKE '%ERP_NAP_AUTHORITY_NOT_LIVE%' ORDER BY proname`;
        expect(guards.map((g) => g.proname)).toEqual(expect.arrayContaining(['erp_employment_submission_guard', 'erp_filing_obligation_guard']));
        expect(guards.filter((g) => /current_date/i.test(g.body) || !g.body.includes('erp_nap_today()')).map((g) => g.proname)).toEqual([]);
    });

    it('keeps another workspace out, and a workspace without ERP', async () => {
        const owner = await ctxOf(T1, user.owner);
        const owner2 = await ctxOf(T2, user.owner2);
        const owner3 = await ctxOf(T3, user.owner3);
        expect((await listErpFilings(owner)).length).toBeGreaterThan(0);
        expect(await listErpFilings(owner2)).toEqual([]);
        expect(await listNapAuthorities(owner2)).toEqual([]);
        const mine = (await listErpFilings(owner))[0];
        expect(await reasonOf(recordErpFilingOutcome(owner2, mine.id, { outcome: 'NOT_REQUIRED', expectedVersion: mine.version }))).toBe('status-404');
        expect(await reasonOf(listErpFilings(owner3))).not.toBe('resolved');
        expect(await reasonOf(requestNapAuthority(owner3, authorityInput()))).not.toBe('resolved');
    });
});
