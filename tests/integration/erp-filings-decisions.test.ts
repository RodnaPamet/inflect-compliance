/**
 * WHAT ERP'S FILING REGISTER REFUSES, REPLAYS AND RECORDS (Inflect Business
 * P14.2b), against the real database with row-level security live.
 *
 * `erp-filings.test.ts` walks an authority and a filing through their lives.
 * This suite holds the decisions beside that path: which field a refused
 * request names, that a stale page changes nothing, that a repeated command
 * answers the first result, that a record of another workspace is a 404
 * rather than a refusal that says it exists, and that only a change which
 * happened leaves an audit row.
 */
import { randomUUID } from 'crypto';
import { PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { openErpAreas } from '../helpers/erp-cutover-fixture';
import { ledgerWorld } from '../helpers/erp-ledger-fixture';
import type { RequestContext } from '@/app-layer/types';
import { NAP_AUTHORITY_SERVICES } from '@/lib/erp/nap-authority';
import { createErpBook } from '@/app-layer/usecases/erp/books';
import {
    activateNapAuthority,
    createErpFiling,
    handOffErpFiling,
    listErpFilings,
    recordErpFilingOutcome,
    recordNapAuthorityCheck,
    requestNapAuthority,
    revokeNapAuthority,
    type ErpFilingInput,
    type NapAuthorityRequestInput,
} from '@/app-layer/usecases/erp/filings';

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(180_000);
const w = ledgerWorld(prisma, 'erpfd');

const TAXPAYER = '123456789';
const DAY = 86_400_000;
/** A well-formed id no record holds. */
const UNKNOWN = 'no-such-record';
/** Longer than any record id. */
const MALFORMED = 'x'.repeat(65);

let owner: RequestContext;
let controller: RequestContext;
let foreign: RequestContext;
let seq = 0;

function dayOffset(n: number): string {
    return new Date(Date.now() + n * DAY).toISOString().slice(0, 10);
}

/** What a refused promise names: its reason (or status) and the field. */
async function refusalOf(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const e = err as { status?: number; details?: { reason?: string; field?: string } };
        const reason = e.details?.reason ?? `status-${e.status ?? 'none'}`;
        return e.details?.field ? `${reason}:${e.details.field}` : reason;
    }
    return 'resolved';
}

/** The actions audited for one record, oldest first. */
async function audited(entityId: string): Promise<string[]> {
    const rows = await prisma.auditLog.findMany({
        where: { tenantId: w.T1, entityId, action: { startsWith: 'ERP_' } }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], select: { action: true },
    });
    return rows.map((r) => r.action);
}

function authorityInput(over: Partial<NapAuthorityRequestInput> = {}): NapAuthorityRequestInput {
    return {
        taxpayerId: TAXPAYER, representativeRef: 'MANDATE-2026/17', services: ['VAT_RETURN', 'SAF_T', 'SOCIAL_INSURANCE_DECLARATION'], credentialKind: 'KEP', secretRef: 'vault://hsm-1/nap/signer',
        delegationEvidenceRef: 'DOC-2026-0042', validFrom: dayOffset(-1), validTo: dayOffset(300), ...over,
    };
}

/** The same request with a value the type forbids, as a caller of the route could send. */
function badAuthority(over: Record<string, unknown>): NapAuthorityRequestInput {
    return { ...authorityInput(), ...over } as NapAuthorityRequestInput;
}

/** Requested by the owner, activated by the controller: version 2. */
async function activeAuthority(over: Partial<NapAuthorityRequestInput> = {}) {
    const { authority, activationCode } = await requestNapAuthority(owner, authorityInput(over));
    return activateNapAuthority(controller, authority.id, { activationCode, expectedVersion: authority.version });
}

async function newBook(): Promise<string> {
    const book = await createErpBook(owner, {
        code: `FD${++seq}`, entityLabel: 'Synthetic Ltd', taxpayerId: TAXPAYER, openingPeriod: '2026-01',
    });
    await openErpAreas(prisma, { tenantId: w.T1, bookId: book.id, ownerUserId: w.user.owner, controllerUserId: w.user.controller });
    return book.id;
}

/** Of a service filed by hand: VAT and VIES go with an approved package (`erp-tax-packages.test.ts`), corporate tax and SAF-T with an attempt (`erp-filing-attempts.test.ts`). */
async function newFiling(over: Partial<ErpFilingInput> = {}) {
    return createErpFiling(owner, {
        bookId: over.bookId ?? (await newBook()), service: 'SOCIAL_INSURANCE_DECLARATION', periodLabel: '2026-02', deadline: '2026-03-14', ...over,
    });
}

const authorityRow = (id: string) => prisma.erpNapAuthority.findFirstOrThrow({ where: { id }, orderBy: { id: 'asc' } });
const filingRow = (id: string) => prisma.erpFilingObligation.findFirstOrThrow({ where: { id }, orderBy: { id: 'asc' } });

beforeAll(async () => {
    await w.setUp();
    owner = await w.ctxOf(w.T1, 'owner');
    controller = await w.ctxOf(w.T1, 'controller');
    foreign = await w.ctxOf(w.T2, 'owner2');
});

afterAll(async () => {
    await w.tearDown([
        (x) => prisma.erpFilingObligation.deleteMany(x),
        (x) => prisma.erpNapAuthority.deleteMany(x),
    ]);
    await prisma.$disconnect();
});

describe('requesting an authority', () => {
    test('a request that cannot be honoured names its field and stores nothing', async () => {
        const mark = `REFUSED-${randomUUID().slice(0, 8)}`;
        const refused: [Record<string, unknown>, string][] = [
            [{ taxpayerId: 123456789 }, 'ERP_FIELD_INVALID:taxpayerId'],
            [{ taxpayerId: '12345678' }, 'ERP_FIELD_INVALID:taxpayerId'],
            [{ delegationEvidenceRef: 42 }, 'ERP_FIELD_INVALID:delegationEvidenceRef'],
            [{ secretRef: 7 }, 'ERP_FIELD_INVALID:secretRef'],
            [{ services: 'VAT_RETURN' }, 'ERP_FIELD_INVALID:services'],
            [{ services: [] }, 'ERP_FIELD_INVALID:services'],
            [{ services: ['VAT_RETURN', 'PAYROLL_RETURN'] }, 'ERP_FIELD_INVALID:services'],
            [{ services: Array.from({ length: NAP_AUTHORITY_SERVICES.length + 1 }, () => 'VAT_RETURN') }, 'ERP_FIELD_INVALID:services'],
            [{ validFrom: '2026-02-30' }, 'ERP_FIELD_INVALID:validTo'],
            [{ validTo: 'next year' }, 'ERP_FIELD_INVALID:validTo'],
            [{ validFrom: dayOffset(10), validTo: dayOffset(9) }, 'ERP_FIELD_INVALID:validTo'],
            [{ validFrom: dayOffset(-10), validTo: dayOffset(-2) }, 'ERP_FIELD_INVALID:validTo'],
            [{ validFrom: dayOffset(0), validTo: dayOffset(366) }, 'ERP_NAP_AUTHORITY_TOO_LONG'],
        ];
        for (const [over, reason] of refused) {
            expect([over, await refusalOf(requestNapAuthority(owner, badAuthority({ representativeRef: mark, ...over })))]).toEqual([over, reason]);
        }
        expect(await prisma.erpNapAuthority.count({ where: { tenantId: w.T1, representativeRef: mark } })).toBe(0);
    });

    test('a service named twice is kept once, in a fixed order', async () => {
        const { authority } = await requestNapAuthority(owner, authorityInput({ services: ['VAT_RETURN', 'SAF_T', 'VAT_RETURN'] }));
        expect(authority).toMatchObject({ services: ['SAF_T', 'VAT_RETURN'], status: 'REQUESTED', canActivate: false });
        expect(await audited(authority.id)).toEqual(['ERP_NAP_AUTHORITY_REQUESTED']);
    });
});

describe('an authority that is not there, or not as it was read', () => {
    test('an unknown id, a malformed one and another workspace\'s authority all read as not found', async () => {
        const { authority, activationCode } = await requestNapAuthority(owner, authorityInput());
        const at = [
            [owner, UNKNOWN], [owner, MALFORMED], [foreign, authority.id],
        ] as const;
        for (const [ctx, id] of at) {
            expect(await refusalOf(activateNapAuthority(ctx, id, { activationCode, expectedVersion: 1 }))).toBe('status-404');
            expect(await refusalOf(revokeNapAuthority(ctx, id, { revocationCode: 'OTHER', expectedVersion: 1 }))).toBe('status-404');
            expect(await refusalOf(recordNapAuthorityCheck(ctx, id, { outcome: 'OK' }))).toBe('status-404');
        }
        expect(await authorityRow(authority.id)).toMatchObject({ status: 'REQUESTED', version: 1, lastCheckOutcome: null });
        expect(await audited(authority.id)).toEqual(['ERP_NAP_AUTHORITY_REQUESTED']);
    });

    test('an activation from a stale page, or without its code, spends nothing; the right one then works', async () => {
        const { authority, activationCode } = await requestNapAuthority(owner, authorityInput());
        expect(await refusalOf(activateNapAuthority(controller, authority.id, { activationCode, expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        const noCode = { activationCode: undefined, expectedVersion: 1 } as unknown as { activationCode: string; expectedVersion: number };
        expect(await refusalOf(activateNapAuthority(controller, authority.id, noCode))).toBe('ERP_NAP_ACTIVATION_CODE_INVALID');
        expect(await authorityRow(authority.id)).toMatchObject({ status: 'REQUESTED', version: 1, activatedByUserId: null });

        const active = await activateNapAuthority(controller, authority.id, { activationCode, expectedVersion: 1 });
        expect(active).toMatchObject({ status: 'ACTIVE', state: 'ACTIVE', version: 2, activatedByUserId: w.user.controller, canActivate: false });
        expect(await refusalOf(activateNapAuthority(controller, authority.id, { activationCode, expectedVersion: 2 }))).toBe('ERP_NAP_AUTHORITY_NOT_REQUESTED');
        expect(await audited(authority.id)).toEqual(['ERP_NAP_AUTHORITY_REQUESTED', 'ERP_NAP_AUTHORITY_ACTIVATED']);
    });

    test('a revocation needs a known code and the version read; repeated, it answers the first one', async () => {
        const authority = await activeAuthority();
        const unknownCode = { revocationCode: 'BORED', expectedVersion: 2 } as unknown as Parameters<typeof revokeNapAuthority>[2];
        expect(await refusalOf(revokeNapAuthority(owner, authority.id, unknownCode))).toBe('ERP_FIELD_INVALID:revocationCode');
        expect(await refusalOf(revokeNapAuthority(owner, authority.id, { revocationCode: 'OTHER', expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        expect(await authorityRow(authority.id)).toMatchObject({ status: 'ACTIVE', version: 2, revocationCode: null });

        const revoked = await revokeNapAuthority(owner, authority.id, { revocationCode: 'WRONG_SCOPE', expectedVersion: 2 });
        expect(revoked).toMatchObject({ status: 'REVOKED', state: 'REVOKED', version: 3, replayed: false });
        const again = await revokeNapAuthority(controller, authority.id, { revocationCode: 'OTHER', expectedVersion: 1 });
        expect(again).toMatchObject({ revocationCode: 'WRONG_SCOPE', revokedByUserId: w.user.owner, version: 3, replayed: true });
        expect((await audited(authority.id)).filter((a) => a === 'ERP_NAP_AUTHORITY_REVOKED')).toHaveLength(1);
    });

    test('a check keeps a known outcome only, and moves no version', async () => {
        const authority = await activeAuthority();
        const unknownOutcome = { outcome: 'PROBABLY_FINE' } as unknown as Parameters<typeof recordNapAuthorityCheck>[2];
        expect(await refusalOf(recordNapAuthorityCheck(owner, authority.id, unknownOutcome))).toBe('ERP_FIELD_INVALID:outcome');
        expect(await authorityRow(authority.id)).toMatchObject({ lastCheckOutcome: null, lastCheckedAt: null });
        const checked = await recordNapAuthorityCheck(owner, authority.id, { outcome: 'MISMATCH' });
        expect(checked).toMatchObject({ lastCheckOutcome: 'MISMATCH', status: 'ACTIVE', version: 2 });
        expect((await audited(authority.id)).filter((a) => a === 'ERP_NAP_AUTHORITY_CHECKED')).toHaveLength(1);
    });
});

describe('the register', () => {
    test('a filing with a bad service, period or deadline, or for a book or authority not there, is not added', async () => {
        const bookId = await newBook();
        const authority = await activeAuthority();
        const base = { bookId, service: 'VAT_RETURN', periodLabel: '2026-02', deadline: '2026-03-14' };
        const refused: [RequestContext, Record<string, unknown>, string][] = [
            [owner, { service: 'PAYROLL_RETURN' }, 'ERP_FIELD_INVALID:service'],
            [owner, { periodLabel: '2026' }, 'ERP_FIELD_INVALID:periodLabel'],
            [owner, { service: 'CIT_ANNUAL_RETURN' }, 'ERP_FIELD_INVALID:periodLabel'],
            [owner, { deadline: '14.03.2026' }, 'ERP_FIELD_INVALID:deadline'],
            [owner, { bookId: MALFORMED }, 'status-404'],
            [owner, { bookId: UNKNOWN }, 'status-404'],
            [owner, { authorityId: UNKNOWN }, 'status-404'],
            [foreign, {}, 'status-404'],
            [foreign, { authorityId: authority.id }, 'status-404'],
        ];
        for (const [ctx, over, reason] of refused) {
            expect([over, await refusalOf(createErpFiling(ctx, { ...base, ...over } as ErpFilingInput))]).toEqual([over, reason]);
        }
        expect(await prisma.erpFilingObligation.count({ where: { bookId } })).toBe(0);
    });

    test('the authority named at the start is kept; the same service and period answers the first filing', async () => {
        const authority = await activeAuthority();
        const first = await newFiling({ authorityId: authority.id });
        expect(first).toMatchObject({ authorityId: authority.id, status: 'OPEN', channel: 'PORTAL_HANDOFF', deadline: '2026-03-14', replayed: false });
        // A later deadline does not rewrite the obligation already recorded.
        const again = await newFiling({ bookId: first.bookId, deadline: '2026-04-14' });
        expect(again).toMatchObject({ id: first.id, deadline: '2026-03-14', authorityId: authority.id, replayed: true });
        expect(await audited(first.id)).toEqual(['ERP_FILING_ADDED']);
    });

    test('the list narrows by book and by state, by deadline, and never crosses the workspace', async () => {
        const bookId = await newBook();
        const later = await newFiling({ bookId, periodLabel: '2026-03', deadline: '2026-04-14' });
        const sooner = await newFiling({ bookId });
        const other = await newFiling();
        await recordErpFilingOutcome(owner, later.id, { outcome: 'NOT_REQUIRED', expectedVersion: 1 });

        expect((await listErpFilings(owner, { bookId })).map((f) => f.id)).toEqual([sooner.id, later.id]);
        expect((await listErpFilings(owner, { bookId, status: 'OPEN' })).map((f) => f.id)).toEqual([sooner.id]);
        expect((await listErpFilings(owner, { bookId, status: 'FILED' }))).toEqual([]);
        const all = (await listErpFilings(owner)).map((f) => f.id);
        expect(all).toEqual(expect.arrayContaining([sooner.id, later.id, other.id]));
        expect(await listErpFilings(foreign, { bookId })).toEqual([]);
    });
});

describe('handing off', () => {
    test('a filing not there, an authority not there and one not yet valid each refuse; the filing stays open', async () => {
        const filing = await newFiling();
        const authority = await activeAuthority();
        for (const [ctx, id] of [[owner, MALFORMED], [owner, UNKNOWN], [foreign, filing.id]] as const) {
            expect(await refusalOf(handOffErpFiling(ctx, id, { authorityId: authority.id, expectedVersion: 1 }))).toBe('status-404');
        }
        expect(await refusalOf(handOffErpFiling(owner, filing.id, { authorityId: UNKNOWN, expectedVersion: 1 }))).toBe('status-404');
        const future = await activeAuthority({ validFrom: dayOffset(30), validTo: dayOffset(60) });
        expect(future.state).toBe('NOT_YET_VALID');
        expect(await refusalOf(handOffErpFiling(owner, filing.id, { authorityId: future.id, expectedVersion: 1 }))).toBe('ERP_NAP_AUTHORITY_NOT_YET_VALID');
        expect(await filingRow(filing.id)).toMatchObject({ status: 'OPEN', version: 1, authorityId: null, handedOffAt: null });
        expect(await audited(filing.id)).toEqual(['ERP_FILING_ADDED']);
    });

    test('a stale page is refused, a repeat answers the first handoff, another authority is not swapped in', async () => {
        const filing = await newFiling();
        const [authority, second] = [await activeAuthority(), await activeAuthority()];
        expect(await refusalOf(handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: 2 }))).toBe('ERP_STALE_VERSION');
        const done = await handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: 1 });
        expect(done).toMatchObject({ status: 'HANDED_OFF', version: 2, handedOffByUserId: w.user.owner, replayed: false });
        expect(done).not.toHaveProperty('book');

        const again = await handOffErpFiling(controller, filing.id, { authorityId: authority.id, expectedVersion: 1 });
        expect(again).toMatchObject({ version: 2, handedOffByUserId: w.user.owner, replayed: true });
        expect(await refusalOf(handOffErpFiling(owner, filing.id, { authorityId: second.id, expectedVersion: 1 }))).toBe('ERP_FILING_NOT_OPEN');
        expect(await refusalOf(handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: 2 }))).toBe('ERP_FILING_NOT_OPEN');
        expect(await filingRow(filing.id)).toMatchObject({ authorityId: authority.id, version: 2 });
        expect(await audited(filing.id)).toEqual(['ERP_FILING_ADDED', 'ERP_FILING_HANDED_OFF']);
    });

    test('a filing stored for direct submission is still not handed off while the channel is unverified', async () => {
        const bookId = await newBook();
        const authority = await activeAuthority();
        const direct = await prisma.erpFilingObligation.create({
            data: { tenantId: w.T1, bookId, service: 'VAT_RETURN', periodLabel: '2026-02', deadline: new Date('2026-03-14'), channel: 'NAP_DIRECT' },
        });
        expect(await refusalOf(handOffErpFiling(owner, direct.id, { authorityId: authority.id, expectedVersion: 1 }))).toBe('ERP_FILING_CHANNEL_NOT_VERIFIED');
        expect(await filingRow(direct.id)).toMatchObject({ status: 'OPEN', version: 1 });
    });
});

describe('recording an outcome', () => {
    test('a receipt needs its day and its reference, on the version read; repeated, it answers the first', async () => {
        const filing = await newFiling();
        const authority = await activeAuthority();
        const receipt = { outcome: 'FILED' as const, filingReference: 'BG-2026-000123', filedOn: '2026-03-10', expectedVersion: 2 };
        // Open still: nothing was handed off to be filed.
        expect(await refusalOf(recordErpFilingOutcome(owner, filing.id, { ...receipt, expectedVersion: 1 }))).toBe('ERP_FILING_STATE');
        await handOffErpFiling(owner, filing.id, { authorityId: authority.id, expectedVersion: 1 });

        expect(await refusalOf(recordErpFilingOutcome(owner, filing.id, { ...receipt, filedOn: undefined }))).toBe('ERP_FIELD_INVALID:filedOn');
        expect(await refusalOf(recordErpFilingOutcome(owner, filing.id, { ...receipt, filedOn: '2026-13-01' }))).toBe('ERP_FIELD_INVALID:filedOn');
        expect(await refusalOf(recordErpFilingOutcome(owner, filing.id, { ...receipt, filingReference: undefined }))).toBe('ERP_FIELD_INVALID:filingReference');
        expect(await refusalOf(recordErpFilingOutcome(owner, filing.id, { ...receipt, expectedVersion: 1 }))).toBe('ERP_STALE_VERSION');
        for (const [ctx, id] of [[owner, MALFORMED], [owner, UNKNOWN], [foreign, filing.id]] as const) {
            expect(await refusalOf(recordErpFilingOutcome(ctx, id, receipt))).toBe('status-404');
        }
        expect(await filingRow(filing.id)).toMatchObject({ status: 'HANDED_OFF', version: 2, filingReference: null });

        const filed = await recordErpFilingOutcome(owner, filing.id, receipt);
        expect(filed).toMatchObject({ status: 'FILED', version: 3, filingReference: 'BG-2026-000123', filedOn: '2026-03-10', recordedByUserId: w.user.owner, replayed: false });
        const again = await recordErpFilingOutcome(controller, filing.id, { ...receipt, filingReference: 'BG-2026-000999' });
        expect(again).toMatchObject({ filingReference: 'BG-2026-000123', recordedByUserId: w.user.owner, version: 3, replayed: true });
        // The same outcome from a page that already shows it is not a repeat.
        expect(await refusalOf(recordErpFilingOutcome(owner, filing.id, { ...receipt, expectedVersion: 3 }))).toBe('ERP_FILING_STATE');
        expect(await audited(filing.id)).toEqual(['ERP_FILING_ADDED', 'ERP_FILING_HANDED_OFF', 'ERP_FILING_FILED']);
    });

    test('an open filing is marked not required once, and a handed-off one never is', async () => {
        const [open, handed] = [await newFiling(), await newFiling()];
        const authority = await activeAuthority();
        await handOffErpFiling(owner, handed.id, { authorityId: authority.id, expectedVersion: 1 });
        expect(await refusalOf(recordErpFilingOutcome(owner, handed.id, { outcome: 'NOT_REQUIRED', expectedVersion: 2 }))).toBe('ERP_FILING_STATE');
        expect(await refusalOf(recordErpFilingOutcome(owner, open.id, { outcome: 'NOT_REQUIRED', expectedVersion: 4 }))).toBe('ERP_STALE_VERSION');

        const done = await recordErpFilingOutcome(owner, open.id, { outcome: 'NOT_REQUIRED', expectedVersion: 1 });
        expect(done).toMatchObject({ status: 'NOT_REQUIRED', version: 2, filingReference: null, filedOn: null, replayed: false });
        expect(await recordErpFilingOutcome(owner, open.id, { outcome: 'NOT_REQUIRED', expectedVersion: 1 })).toMatchObject({ version: 2, replayed: true });
        expect(await refusalOf(handOffErpFiling(owner, open.id, { authorityId: authority.id, expectedVersion: 2 }))).toBe('ERP_FILING_NOT_OPEN');
        expect(await audited(open.id)).toEqual(['ERP_FILING_ADDED', 'ERP_FILING_NOT_REQUIRED']);
        expect(await filingRow(handed.id)).toMatchObject({ status: 'HANDED_OFF', version: 2 });
    });
});
