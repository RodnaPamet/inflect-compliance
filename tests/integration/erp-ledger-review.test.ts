/**
 * P15.H — THE GENERAL LEDGER HARDENING REVIEW (Inflect Business), against the
 * real database with row-level security live, through the real usecases,
 * route handlers and database triggers.
 *
 * It re-checks P15.1 to P15.3 and tries to disprove "a balanced journal is
 * right":
 *
 *   - a balanced entry to the wrong control account, by hand, by a source
 *     naming another subledger, and written straight into the database;
 *   - a correct source replayed under different event ids, at once;
 *   - a revised source document posted beside its live earlier revision, and
 *     an older revision arriving after a newer one (the defect this review
 *     fixed);
 *   - postings racing a period close, and a late writer after it;
 *   - a one-cent imbalance and invalid dimensions, in the usecase and in the
 *     database;
 *   - the journal and the receivables and payables subledgers agreeing by
 *     source and currency, across a BGN and a EUR period;
 *   - balances rebuilt from the raw lines after a worker crashed mid-posting,
 *     compared for every account, currency and period;
 *   - an ERP-only workspace (no CRM, GRC or Audit), a `*` API key, a
 *     workspace without ERP, stale permissions and a withdrawn grant;
 *   - recovery in isolation: posting paused, reports unchanged, corrected by
 *     an approved reversal, posting resumed;
 *   - the boundaries.
 *
 * Every fixture is synthetic. Nothing is filed, paid or sent.
 */
import { randomUUID } from 'crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { NextRequest } from 'next/server';
import { PrismaClient, Role } from '@prisma/client';
import { withoutNamedAddresses } from '../helpers/erp-public-sources';
import { prismaTestClient } from '../helpers/db';
import { repoRelativeFiles, REPO_ROOT } from '../helpers/repo-files';
import { makeRequestContext } from '../helpers/make-context';
import { deleteAuditRowsForTenants, deleteAuditRowsForUsers } from '../helpers/audit-cleanup';
import { lockPeriodForTest } from '../helpers/erp-close';
import { hashForLookup } from '@/lib/security/encryption';
import { generateApiKey } from '@/lib/auth/api-key-auth';
import { resolveTenantContext } from '@/lib/tenant-context';
import type { RequestContext } from '@/app-layer/types';
import { closeErpFiscalPeriod, createErpBook, getErpBook, openErpFiscalPeriod } from '@/app-layer/usecases/erp/books';
import { createErpAccount, createErpDimensionValue, updateErpDimensionValue } from '@/app-layer/usecases/erp/ledger-accounts';
import { createErpCustomer, createErpSupplier } from '@/app-layer/usecases/erp/master-records';
import {
    discardErpJournal,
    draftErpJournal,
    postErpJournal,
    postErpSourceEvent,
    reverseErpJournal,
    type ErpSourcePostingInput,
} from '@/app-layer/usecases/erp/journals';
import { getErpSubledgerReconciliation, getErpTrialBalance } from '@/app-layer/usecases/erp/ledger-reports';
import * as journalsRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/journals/route';
import * as postRoute from '@/app/api/t/[tenantSlug]/erp/journals/[journalId]/post/route';
import * as reversalRoute from '@/app/api/t/[tenantSlug]/erp/journals/[journalId]/reversal/route';
import * as closeRoute from '@/app/api/t/[tenantSlug]/erp/periods/[periodId]/close/route';
import * as trialBalanceRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/trial-balance/route';
import * as reconciliationRoute from '@/app/api/t/[tenantSlug]/erp/books/[bookId]/subledger-reconciliation/route';
import * as ledgerRoute from '@/app/api/t/[tenantSlug]/erp/accounts/[accountId]/ledger/route';
import * as traceRoute from '@/app/api/t/[tenantSlug]/erp/journal-lines/[lineId]/trace/route';
import * as accountsRoute from '@/app/api/t/[tenantSlug]/crm/accounts/route';
import * as controlsRoute from '@/app/api/t/[tenantSlug]/controls/route';
import * as searchRoute from '@/app/api/t/[tenantSlug]/search/route';

// The brake is a leaf module, so the recovery is rehearsed without editing it.
const brake = { active: true };
jest.mock('@/lib/erp/posting-brake', () => ({
    get ERP_POSTING_ACTIVE() {
        return brake.active;
    },
}));

// A worker crash: the audit write after a posting throws once, inside the
// posting's transaction, so everything the posting wrote rolls back.
const crash = { onAction: null as string | null };
jest.mock('@/app-layer/events/audit', () => {
    const actual = jest.requireActual('@/app-layer/events/audit');
    return {
        ...actual,
        logEvent: (...args: unknown[]) => {
            const entry = args[2] as { action?: string } | undefined;
            if (crash.onAction !== null && entry?.action === crash.onAction) {
                crash.onAction = null;
                throw new Error('simulated worker crash');
            }
            return (actual.logEvent as (...a: unknown[]) => unknown)(...args);
        },
    };
});

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

const SUITE = randomUUID().slice(0, 8);
/** An EXPLICIT organization granted ERP alone: no CRM, GRC or Audit. */
const SOLO = `erplh-solo-${SUITE}`;
/** Another organization's ERP workspace; its grant is withdrawn at the end. */
const OTHER = `erplh-other-${SUITE}`;
/** Flagged for ERP, but its organization holds no grant. */
const NOERP = `erplh-noerp-${SUITE}`;
const TENANTS = [SOLO, OTHER, NOERP];

const savedErp = process.env.MODULE_PREVIEW_ERP_TENANTS;
const orgIds: Record<string, string> = {};
const keys: Record<string, string> = {};
const users: Record<string, string> = {};
const userIds: string[] = [];

async function makeUser(name: string): Promise<string> {
    const email = `erplh-${name}-${SUITE}@example.test`;
    const id = (await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: `Ledger ${name}` } })).id;
    users[name] = id;
    userIds.push(id);
    return id;
}

async function ctxOf(tenantId: string, name: string): Promise<RequestContext> {
    const t = await resolveTenantContext({ tenantId }, users[name]);
    return makeRequestContext(t.role, {
        requestId: randomUUID(),
        userId: users[name],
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

/** The reason a raw database write was refused with, from the trigger's message. */
async function dbRefusal(p: Promise<unknown>): Promise<string> {
    try {
        await p;
    } catch (err) {
        const m = /(ERP_[A-Z_]+):/.exec(String((err as Error).message));
        return m ? m[1] : String((err as Error).message).slice(0, 120);
    }
    return 'resolved';
}

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;
/** One request to a real route handler, as an API client holding a `*` key. */
async function call(handler: unknown, method: string, url: string, tenant: string, body?: unknown, params: Record<string, string> = {}) {
    const headers = new Headers({ authorization: `Bearer ${keys[tenant]}` });
    if (body !== undefined) headers.set('content-type', 'application/json');
    const req = new NextRequest(`http://localhost${url}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const res = await (handler as Handler)(req, { params: Promise.resolve({ tenantSlug: tenant, ...params }) });
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const reason = (json?.error as { details?: { reason?: string } } | undefined)?.details?.reason ?? null;
    return { status: res.status, json, reason };
}

let seq = 0;
const cmd = () => `cmd-${SUITE}-${++seq}`;
const line = (accountCode: string, side: 'DEBIT' | 'CREDIT', amount: string, extra: Record<string, unknown> = {}) =>
    ({ accountCode, side, amount, ...extra });

/**
 * A book opening in December 2025 (a BGN period) with January to March 2026
 * open (EUR), and a small chart: cash, inventory, a receivable and a payable
 * control account, expenses with a required cost centre, revenue and a
 * restricted equity account.
 */
async function openBook(tenant: string, code: string, taxpayerId: string) {
    const owner = await ctxOf(tenant, 'owner');
    const book = await createErpBook(owner, { code, entityLabel: `Ledger Review ${code} AD`, taxpayerId, openingPeriod: '2025-12' });
    for (const p of ['2026-01', '2026-02', '2026-03']) await openErpFiscalPeriod(owner, book.id, { periodCode: p });
    const acct = (c: string, nature: 'DEBIT' | 'CREDIT', extra: Record<string, unknown> = {}) =>
        createErpAccount(owner, book.id, { code: c, label: `Account ${c}`, nature, kind: 'POSTING', effectiveFrom: '2025-12-01', ...extra });
    await acct('501', 'DEBIT');
    await acct('304', 'DEBIT', { controlKind: 'INVENTORY' });
    await acct('411', 'DEBIT', { controlKind: 'RECEIVABLE' });
    await acct('401', 'CREDIT', { controlKind: 'PAYABLE' });
    await acct('602', 'DEBIT', { requiredDimensions: ['COST_CENTER'] });
    await acct('603', 'DEBIT');
    await acct('702', 'CREDIT');
    await acct('101', 'CREDIT', { restricted: true });
    const cc = await createErpDimensionValue(owner, book.id, { dimension: 'COST_CENTER', code: 'OPS', label: 'Operations' });
    await createErpDimensionValue(owner, book.id, { dimension: 'PROJECT', code: 'P1', label: 'Project one' });
    const closed = await createErpDimensionValue(owner, book.id, { dimension: 'COST_CENTER', code: 'OLD', label: 'Retired' });
    await updateErpDimensionValue(owner, closed.id, { expectedVersion: closed.version, active: false });
    return { bookId: book.id, costCenterId: cc.id };
}

async function periodOf(ctx: RequestContext, bookId: string, code: string) {
    return (await getErpBook(ctx, bookId)).periods.find((p) => p.periodCode === code)!;
}

function sale(bookId: string, customerId: string, over: Partial<ErpSourcePostingInput> = {}): ErpSourcePostingInput {
    void bookId;
    return {
        eventId: `evt-${randomUUID()}`, sourceSystem: 'SALES', documentType: 'INVOICE', sourceId: 'INV-1', revision: 1, effectType: 'ISSUE',
        subledger: 'RECEIVABLE', entryDate: '2026-01-15',
        lines: [line('411', 'DEBIT', '120.00', { customerId, documentRef: 'INV-1' }), line('702', 'CREDIT', '120.00')],
        ...over,
    };
}

/**
 * Write a journal straight into the database with the owning client: the
 * triggers are the only thing between it and the books.
 */
async function rawDraft(
    tenant: string, bookId: string, periodCode: string, kind: 'MANUAL' | 'SOURCE',
    lines: Array<{ code: string; debit: number; credit: number; costCenterId?: string }>,
    source: { sourceSystem: string; subledger?: 'NONE' | 'RECEIVABLE' | 'PAYABLE' | 'INVENTORY' },
) {
    const period = await prisma.erpFiscalPeriod.findFirstOrThrow({ where: { tenantId: tenant, bookId, periodCode } });
    const accounts = await prisma.erpAccount.findMany({ where: { tenantId: tenant, bookId, code: { in: lines.map((l) => l.code) } } });
    const id = `raw${randomUUID().replace(/-/g, '').slice(0, 22)}`;
    const total = lines.reduce((s, l) => s + l.debit, 0);
    await prisma.erpJournal.create({
        data: {
            id, tenantId: tenant, bookId, periodId: period.id, kind, entryDate: period.startsOn, documentDate: period.startsOn,
            currency: period.currency, totalMinor: total, lineCount: lines.length, commandKey: `raw:${id}`, commandHash: RAW_HASH,
        },
    });
    await prisma.erpJournalLine.createMany({
        data: lines.map((l, i) => ({
            tenantId: tenant, bookId, journalId: id, lineNo: i + 1, accountId: accounts.find((a) => a.code === l.code)!.id,
            debitMinor: l.debit, creditMinor: l.credit, amountMinor: l.debit + l.credit, lineCurrency: period.currency, rate: '1',
            costCenterId: l.costCenterId ?? null,
        })),
    });
    await prisma.erpSourceEvent.create({
        data: {
            tenantId: tenant, bookId, journalId: id, eventId: `raw:${id}`, sourceSystem: source.sourceSystem, documentType: 'RAW', sourceId: id,
            revision: 1, effectType: 'RAW', subledger: source.subledger ?? 'NONE', payloadHash: RAW_HASH,
        },
    });
    return id;
}

const RAW_HASH = 'a'.repeat(64);
const postRaw = (id: string) => prisma.erpJournal.update({ where: { id }, data: { status: 'POSTED', number: 900_000 + ++seq, postedAt: new Date(), version: 2 } });

/** Every posted line's turnover per account, currency and period, from the raw rows. */
async function rawTurnover(tenant: string, bookId: string) {
    const rows = await prisma.$queryRaw<Array<{ code: string; currency: string; periodCode: string; debit: bigint; credit: bigint }>>`
        SELECT a."code", j."currency", p."periodCode", sum(l."debitMinor")::bigint AS debit, sum(l."creditMinor")::bigint AS credit
          FROM "ErpJournalLine" l
          JOIN "ErpJournal" j ON j."id" = l."journalId"
          JOIN "ErpAccount" a ON a."id" = l."accountId"
          JOIN "ErpFiscalPeriod" p ON p."id" = j."periodId"
         WHERE l."tenantId" = ${tenant} AND l."bookId" = ${bookId} AND j."status" = 'POSTED'
         GROUP BY a."code", j."currency", p."periodCode"`;
    const out: Record<string, [number, number]> = {};
    for (const r of rows) out[`${r.periodCode}|${r.currency}|${r.code}`] = [Number(r.debit), Number(r.credit)];
    return out;
}

const minor = (text: string) => Math.round(Number(text) * 100);

/** The same, read period by period through the trial balance. */
async function reportedTurnover(ctx: RequestContext, bookId: string, periods: string[]) {
    const out: Record<string, [number, number]> = {};
    for (const p of periods) {
        const tb = await getErpTrialBalance(ctx, bookId, { from: p, to: p });
        for (const c of tb.currencies) {
            expect(c.balanced).toBe(true);
            for (const r of c.rows) {
                if (r.debit === '0.00' && r.credit === '0.00') continue;
                out[`${p}|${c.currency}|${r.code}`] = [minor(r.debit), minor(r.credit)];
            }
        }
    }
    return out;
}

beforeAll(async () => {
    process.env.MODULE_PREVIEW_ERP_TENANTS = TENANTS.join(',');
    for (const name of ['owner', 'controller', 'clerk', 'reader']) await makeUser(name);
    for (const t of TENANTS) {
        orgIds[t] = (await prisma.organization.create({
            data: { name: t, slug: t, ...(t === SOLO ? { modulePolicy: 'EXPLICIT' as const } : {}) },
        })).id;
        if (t !== NOERP) await prisma.organizationModuleGrant.create({ data: { organizationId: orgIds[t], module: 'ERP' } });
        await prisma.tenant.create({ data: { id: t, name: t, slug: t, organizationId: orgIds[t] } });
        await prisma.tenantMembership.createMany({
            data: [
                { tenantId: t, userId: users.owner, role: Role.OWNER },
                { tenantId: t, userId: users.controller, role: Role.OWNER },
                { tenantId: t, userId: users.clerk, role: Role.EDITOR },
                { tenantId: t, userId: users.reader, role: Role.READER },
            ],
        });
        const { plaintext, keyHash, keyPrefix } = generateApiKey();
        await prisma.tenantApiKey.create({ data: { tenantId: t, name: `erplh-${SUITE}`, keyPrefix, keyHash, scopes: ['*'], createdById: users.owner } });
        keys[t] = plaintext;
    }
});

afterAll(async () => {
    if (savedErp === undefined) delete process.env.MODULE_PREVIEW_ERP_TENANTS;
    else process.env.MODULE_PREVIEW_ERP_TENANTS = savedErp;
    const inTenants = { where: { tenantId: { in: TENANTS } } };
    await deleteAuditRowsForTenants(prisma, TENANTS);
    await prisma.control.deleteMany(inTenants);
    await prisma.erpOpenItem.deleteMany(inTenants);
    await prisma.erpSourceEvent.deleteMany(inTenants);
    await prisma.erpJournalLine.deleteMany(inTenants);
    await prisma.erpJournal.deleteMany(inTenants);
    await prisma.erpDimensionValue.deleteMany(inTenants);
    await prisma.erpAccount.deleteMany(inTenants);
    await prisma.erpCustomer.deleteMany(inTenants);
    await prisma.erpSupplier.deleteMany(inTenants);
    await prisma.erpAccountingPolicy.deleteMany(inTenants);
    await prisma.erpFiscalPeriod.deleteMany(inTenants);
    await prisma.erpBook.deleteMany(inTenants);
    await prisma.tenantApiKey.deleteMany(inTenants);
    await prisma.tenant.updateMany({ where: { id: { in: TENANTS } }, data: { deletedAt: new Date() } });
    await prisma.tenantMembership.deleteMany(inTenants);
    await prisma.tenant.deleteMany({ where: { id: { in: TENANTS } } });
    await prisma.organization.deleteMany({ where: { id: { in: Object.values(orgIds) } } });
    await deleteAuditRowsForUsers(prisma, userIds);
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    await prisma.$disconnect();
});

afterEach(() => {
    brake.active = true;
    crash.onAction = null;
});

// ─── The challenge: a balanced journal is still wrong ───

describe('a balanced journal is still wrong (the challenge)', () => {
    let bookId = '';
    let customerId = '';
    beforeAll(async () => {
        ({ bookId } = await openBook(SOLO, 'CH', '200000301'));
        customerId = (await createErpCustomer(await ctxOf(SOLO, 'owner'), { legalName: 'Review Customer OOD', countryCode: 'BG' })).id;
    });

    it('refuses a balanced entry to the wrong control account, by hand, by source and in the database', async () => {
        const clerk = await ctxOf(SOLO, 'clerk');
        const owner = await ctxOf(SOLO, 'owner');
        // By hand: a balanced manual entry straight to the receivable.
        expect(await reasonOf(draftErpJournal(clerk, bookId, {
            commandId: cmd(), entryDate: '2026-01-10', lines: [line('411', 'DEBIT', '50.00', { customerId }), line('702', 'CREDIT', '50.00')],
        }))).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        // By a source naming another subledger, or none.
        expect(await reasonOf(postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'WRONG-1', subledger: 'PAYABLE' }))))
            .toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        expect(await reasonOf(postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'WRONG-2', subledger: 'NONE' }))))
            .toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        // Inventory is a control account too.
        expect(await reasonOf(draftErpJournal(clerk, bookId, {
            commandId: cmd(), entryDate: '2026-01-10', lines: [line('304', 'DEBIT', '50.00'), line('501', 'CREDIT', '50.00')],
        }))).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        // In the database: the trigger refuses the posting of either.
        const manual = await rawDraft(SOLO, bookId, '2026-01', 'MANUAL', [{ code: '304', debit: 5000, credit: 0 }, { code: '501', debit: 0, credit: 5000 }], { sourceSystem: 'MANUAL' });
        expect(await dbRefusal(postRaw(manual))).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        const misrouted = await rawDraft(SOLO, bookId, '2026-01', 'SOURCE', [{ code: '411', debit: 5000, credit: 0 }, { code: '702', debit: 0, credit: 5000 }], { sourceSystem: 'SALES', subledger: 'PAYABLE' });
        expect(await dbRefusal(postRaw(misrouted))).toBe('ERP_CONTROL_ACCOUNT_PROTECTED');
        expect(await prisma.erpJournal.count({ where: { tenantId: SOLO, bookId, status: 'POSTED' } })).toBe(0);
        expect(await prisma.erpOpenItem.count({ where: { tenantId: SOLO, bookId } })).toBe(0);
    });

    it('posts a correct source once, whatever event ids it is replayed under, all at once', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        const base = sale(bookId, customerId, { sourceId: 'INV-RACE', lines: [line('411', 'DEBIT', '75.00', { customerId, documentRef: 'INV-RACE' }), line('702', 'CREDIT', '75.00')] });
        const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => postErpSourceEvent(owner, bookId, { ...base, eventId: `evt-race-${SUITE}-${i % 3}` })));
        const ok = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof postErpSourceEvent>>> => r.status === 'fulfilled');
        expect(ok).toHaveLength(8);
        expect(new Set(ok.map((r) => r.value.id)).size).toBe(1);
        expect(ok.filter((r) => !r.value.replayed)).toHaveLength(1);
        expect(await prisma.erpSourceEvent.count({ where: { tenantId: SOLO, bookId, sourceId: 'INV-RACE' } })).toBe(1);
        expect(await prisma.erpOpenItem.count({ where: { tenantId: SOLO, bookId, documentRef: 'INV-RACE' } })).toBe(1);
        // The same business key with other content is refused, never added.
        expect(await reasonOf(postErpSourceEvent(owner, bookId, { ...base, eventId: `evt-race-${SUITE}-x`, lines: [line('411', 'DEBIT', '75.01', { customerId, documentRef: 'INV-RACE' }), line('702', 'CREDIT', '75.01')] })))
            .toBe('ERP_SOURCE_PAYLOAD_CHANGED');
    });

    it('never books two revisions of one document at once, and refuses an older revision after a newer one', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        const controller = await ctxOf(SOLO, 'controller');
        const rev1 = await postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'INV-REV' }));
        const rev2Input = sale(bookId, customerId, {
            sourceId: 'INV-REV', revision: 2, lines: [line('411', 'DEBIT', '130.00', { customerId, documentRef: 'INV-REV' }), line('702', 'CREDIT', '130.00')],
        });
        // The defect this review found: revision 2 posted beside a live revision 1.
        expect(await reasonOf(postErpSourceEvent(owner, bookId, rev2Input))).toBe('ERP_SOURCE_EARLIER_REVISION_LIVE');
        // A drafted, unposted reversal does not free it.
        const reversal = await reverseErpJournal(owner, rev1.id, { commandId: cmd(), entryDate: '2026-01-16' });
        expect(await reasonOf(postErpSourceEvent(owner, bookId, rev2Input))).toBe('ERP_SOURCE_EARLIER_REVISION_LIVE');
        // An approved reversal does.
        await postErpJournal(controller, reversal.id, { expectedVersion: reversal.version });
        const rev2 = await postErpSourceEvent(owner, bookId, rev2Input);
        expect(rev2).toEqual(expect.objectContaining({ status: 'POSTED', replayed: false }));
        // Revision 1 arriving again under a new event id is the same posting, not a new one.
        expect(await postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'INV-REV' }))).toEqual(expect.objectContaining({ id: rev1.id, duplicate: true }));
        // A late revision 2 after revision 3 is in the books is refused.
        const rev3 = sale(bookId, customerId, { sourceId: 'INV-LATE', revision: 3 });
        await postErpSourceEvent(owner, bookId, rev3);
        expect(await reasonOf(postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'INV-LATE', revision: 2 })))).toBe('ERP_SOURCE_REVISION_SUPERSEDED');
        // The receivable carries each document once: 130 for INV-REV, 120 for INV-LATE.
        const items = await prisma.erpOpenItem.groupBy({ by: ['documentRef'], where: { tenantId: SOLO, bookId, documentRef: { in: ['INV-REV', 'INV-1'] } }, _sum: { signedMinor: true } });
        const byRef = Object.fromEntries(items.map((i) => [i.documentRef, i._sum.signedMinor]));
        expect(byRef['INV-REV']).toBe(13000);
        expect(byRef['INV-1']).toBe(12000);
        // A restricted draft revision that was discarded does not hold the next one.
        const draftRev = await postErpSourceEvent(owner, bookId, sale(bookId, customerId, {
            sourceId: 'INV-EQ', effectType: 'EQUITY', subledger: 'NONE', lines: [line('501', 'DEBIT', '10.00'), line('101', 'CREDIT', '10.00')],
        }));
        expect(draftRev.status).toBe('DRAFT');
        const eq2 = sale(bookId, customerId, { sourceId: 'INV-EQ', revision: 2, effectType: 'EQUITY', subledger: 'NONE', lines: [line('501', 'DEBIT', '11.00'), line('101', 'CREDIT', '11.00')] });
        expect(await reasonOf(postErpSourceEvent(owner, bookId, eq2))).toBe('ERP_SOURCE_EARLIER_REVISION_LIVE');
        await discardErpJournal(owner, draftRev.id, { expectedVersion: draftRev.version });
        expect((await postErpSourceEvent(owner, bookId, eq2)).status).toBe('DRAFT');
    });

    it('stops the late writer: postings race a close, and nothing lands in a closed period', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        const controller = await ctxOf(SOLO, 'controller');
        const clerk = await ctxOf(SOLO, 'clerk');
        const { bookId: raceBook } = await openBook(SOLO, 'RACE', '200000302');
        // December (BGN) is closed first; then January races its postings.
        const dec = await periodOf(owner, raceBook, '2025-12');
        await closeErpFiscalPeriod(owner, dec.id, { expectedVersion: dec.version });
        const drafts = [];
        for (let i = 0; i < 6; i += 1) {
            drafts.push(await draftErpJournal(clerk, raceBook, { commandId: cmd(), entryDate: '2026-01-20', lines: [line('603', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')] }));
        }
        const jan = await periodOf(owner, raceBook, '2026-01');
        const outcomes = await Promise.allSettled([
            ...drafts.slice(0, 3).map((d) => postErpJournal(owner, d.id, { expectedVersion: 1 })),
            lockPeriodForTest(prisma, jan.id, controller.userId as string),
            ...drafts.slice(3).map((d) => postErpJournal(owner, d.id, { expectedVersion: 1 })),
            ...[0, 1].map((i) => postErpSourceEvent(owner, raceBook, { ...sale(raceBook, customerId, { sourceId: `RACE-${i}`, entryDate: '2026-01-21', subledger: 'NONE', lines: [line('501', 'DEBIT', '2.00'), line('702', 'CREDIT', '2.00')] }) })),
        ]);
        expect(outcomes[3].status).toBe('fulfilled');
        for (const o of outcomes) {
            if (o.status === 'rejected') expect((o.reason as { details?: { reason?: string } }).details?.reason).toBe('ERP_PERIOD_CLOSED');
        }
        const closedPeriod = await prisma.erpFiscalPeriod.findUniqueOrThrow({ where: { id: jan.id } });
        expect(closedPeriod.status).toBe('CLOSED');
        // Every journal posted in January was posted before the close.
        const late = await prisma.erpJournal.count({ where: { periodId: jan.id, status: 'POSTED', postedAt: { gt: closedPeriod.closedAt! } } });
        expect(late).toBe(0);
        // A late writer after the close stops: by hand, by source, in the database.
        const leftover = drafts.find((_, i) => outcomes[i < 3 ? i : i + 1].status === 'rejected');
        if (leftover) expect(await reasonOf(postErpJournal(owner, leftover.id, { expectedVersion: 1 }))).toBe('ERP_PERIOD_CLOSED');
        expect(await reasonOf(postErpSourceEvent(owner, raceBook, sale(raceBook, customerId, { sourceId: 'LATE', entryDate: '2026-01-25' })))).toBe('ERP_PERIOD_CLOSED');
        expect(await dbRefusal(rawDraft(SOLO, raceBook, '2026-01', 'MANUAL', [{ code: '603', debit: 100, credit: 0 }, { code: '501', debit: 0, credit: 100 }], { sourceSystem: 'MANUAL' })))
            .toBe('ERP_PERIOD_CLOSED');
        // The closed period's trial balance is what was posted before the close.
        const tb = await getErpTrialBalance(owner, raceBook, { from: '2026-01', to: '2026-01' });
        const posted = await prisma.erpJournal.aggregate({ where: { periodId: jan.id, status: 'POSTED' }, _sum: { totalMinor: true } });
        expect(minor(tb.currencies[0]?.totals.debit ?? '0.00')).toBe(posted._sum.totalMinor ?? 0);
    });

    it('agrees the journal with the subledgers by source and currency, across a BGN and a EUR period', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        const controller = await ctxOf(SOLO, 'controller');
        const { bookId: subBook } = await openBook(SOLO, 'SUB', '200000303');
        const supplierId = (await createErpSupplier(owner, { legalName: 'Review Supplier EOOD', countryCode: 'BG' })).id;
        await postErpSourceEvent(owner, subBook, sale(subBook, customerId, { sourceId: 'BGN-1', entryDate: '2025-12-15', lines: [line('411', 'DEBIT', '234.70', { customerId, documentRef: 'BGN-1' }), line('702', 'CREDIT', '234.70')] }));
        const eur = await postErpSourceEvent(owner, subBook, sale(subBook, customerId, { sourceId: 'EUR-1', entryDate: '2026-01-15' }));
        await postErpSourceEvent(owner, subBook, {
            eventId: `evt-${randomUUID()}`, sourceSystem: 'PURCHASES', documentType: 'BILL', sourceId: 'BILL-1', revision: 1, effectType: 'RECEIVE',
            subledger: 'PAYABLE', entryDate: '2026-01-18', lines: [line('603', 'DEBIT', '40.00'), line('401', 'CREDIT', '40.00', { supplierId, documentRef: 'BILL-1' })],
        });
        const rev = await reverseErpJournal(owner, eur.id, { commandId: cmd(), entryDate: '2026-02-02' });
        await postErpJournal(controller, rev.id, { expectedVersion: rev.version });

        const rec = await getErpSubledgerReconciliation(owner, subBook);
        expect(rec.agrees).toBe(true);
        const key = (r: { code: string; currency: string; sourceSystem: string }) => `${r.code}|${r.currency}|${r.sourceSystem}`;
        const byKey = Object.fromEntries(rec.rows.map((r) => [key(r), [r.ledger, r.subledger]]));
        expect(byKey['411|BGN|SALES']).toEqual(['234.70', '234.70']);
        expect(byKey['411|EUR|SALES']).toEqual(['120.00', '120.00']);
        expect(byKey['411|EUR|REVERSAL']).toEqual(['-120.00', '-120.00']);
        expect(byKey['401|EUR|PURCHASES']).toEqual(['-40.00', '-40.00']);
        // Independently, from the raw rows: every control line has its open
        // item, signed as the line, in the journal's currency.
        const mismatched = await prisma.$queryRaw<Array<{ n: bigint }>>`
            SELECT count(*)::bigint AS n
              FROM "ErpJournalLine" l
              JOIN "ErpJournal" j ON j."id" = l."journalId"
              JOIN "ErpAccount" a ON a."id" = l."accountId"
              LEFT JOIN "ErpOpenItem" o ON o."lineId" = l."id"
             WHERE l."bookId" = ${subBook} AND j."status" = 'POSTED' AND a."controlKind" IN ('RECEIVABLE', 'PAYABLE')
               AND (o."id" IS NULL OR o."signedMinor" <> l."debitMinor" - l."creditMinor" OR o."currency" <> j."currency")`;
        expect(Number(mismatched[0].n)).toBe(0);
    });
});

// ─── Imbalance and dimensions ───

describe('the entry itself', () => {
    it('refuses a one-cent imbalance and invalid dimensions, in the usecase and in the database', async () => {
        const clerk = await ctxOf(SOLO, 'clerk');
        const { bookId, costCenterId } = await openBook(SOLO, 'DIM', '200000304');
        const otherBook = await openBook(SOLO, 'DIM2', '200000305');
        const draft = (lines: unknown[]) => draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2026-01-10', lines: lines as never });
        expect(await reasonOf(draft([line('603', 'DEBIT', '100.00'), line('501', 'CREDIT', '99.99')]))).toBe('ERP_JOURNAL_UNBALANCED');
        expect(await reasonOf(draft([line('603', 'DEBIT', '100.001'), line('501', 'CREDIT', '100.001')]))).toBe('ERP_AMOUNT_PRECISION');
        // A required cost centre missing, unknown, retired, or a project's code in its place.
        expect(await reasonOf(draft([line('602', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')]))).toBe('ERP_DIMENSION_REQUIRED');
        expect(await reasonOf(draft([line('602', 'DEBIT', '1.00', { costCenter: 'NOPE' }), line('501', 'CREDIT', '1.00')]))).toBe('ERP_DIMENSION_INVALID');
        expect(await reasonOf(draft([line('602', 'DEBIT', '1.00', { costCenter: 'OLD' }), line('501', 'CREDIT', '1.00')]))).toBe('ERP_DIMENSION_INVALID');
        expect(await reasonOf(draft([line('602', 'DEBIT', '1.00', { costCenter: 'P1' }), line('501', 'CREDIT', '1.00')]))).toBe('ERP_DIMENSION_INVALID');
        expect((await draft([line('602', 'DEBIT', '1.00', { costCenter: 'ops' }), line('501', 'CREDIT', '1.00')])).status).toBe('DRAFT');

        // In the database: a cent off is never posted, and another book's or
        // another dimension's value is never written onto a line.
        const off = await rawDraft(SOLO, bookId, '2026-01', 'MANUAL', [{ code: '603', debit: 10000, credit: 0 }, { code: '501', debit: 0, credit: 9999 }], { sourceSystem: 'MANUAL' });
        expect(await dbRefusal(postRaw(off))).toBe('ERP_JOURNAL_UNBALANCED');
        const project = await prisma.erpDimensionValue.findFirstOrThrow({ where: { bookId, code: 'P1' } });
        expect(await dbRefusal(rawDraft(SOLO, bookId, '2026-01', 'MANUAL', [{ code: '603', debit: 100, credit: 0, costCenterId: project.id }, { code: '501', debit: 0, credit: 100 }], { sourceSystem: 'MANUAL' })))
            .toBe('ERP_DIMENSION_INVALID');
        expect(await dbRefusal(rawDraft(SOLO, bookId, '2026-01', 'MANUAL', [{ code: '603', debit: 100, credit: 0, costCenterId: otherBook.costCenterId }, { code: '501', debit: 0, credit: 100 }], { sourceSystem: 'MANUAL' })))
            .toBe('ERP_DIMENSION_INVALID');
        void costCenterId;
        // A posted line never changes.
        const posted = await draftErpJournal(clerk, bookId, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('603', 'DEBIT', '3.00'), line('501', 'CREDIT', '3.00')] });
        await postErpJournal(clerk, posted.id, { expectedVersion: 1 });
        const l1 = await prisma.erpJournalLine.findFirstOrThrow({ where: { journalId: posted.id, lineNo: 1 } });
        expect(await dbRefusal(prisma.erpJournalLine.update({ where: { id: l1.id }, data: { debitMinor: 301 } }))).toBe('ERP_JOURNAL_LINE_FIXED');
        expect(await dbRefusal(prisma.erpJournal.update({ where: { id: posted.id }, data: { memo: 'edited' } }))).toBe('ERP_JOURNAL_FIXED');
    });
});

// ─── Rebuilding balances after a crash ───

describe('balances rebuilt from the lines', () => {
    it('matches every account, currency and period after a worker crashed mid-posting', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        const controller = await ctxOf(SOLO, 'controller');
        const { bookId } = await openBook(SOLO, 'RB', '200000306');
        const customerId = (await createErpCustomer(owner, { legalName: 'Rebuild Customer AD', countryCode: 'BG' })).id;
        await postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'RB-0', entryDate: '2025-12-20' }));
        const before = await rawTurnover(SOLO, bookId);

        // The worker dies after writing the journal, its lines, its source
        // and its open item, before the posting commits.
        const input = sale(bookId, customerId, { sourceId: 'RB-1', entryDate: '2026-01-05' });
        crash.onAction = 'ERP_JOURNAL_POSTED';
        expect(await reasonOf(postErpSourceEvent(owner, bookId, input))).toBe('status-none');
        expect(await prisma.erpSourceEvent.count({ where: { bookId, sourceId: 'RB-1' } })).toBe(0);
        expect(await prisma.erpJournal.count({ where: { bookId, status: { not: 'DISCARDED' } } })).toBe(1);
        expect(await rawTurnover(SOLO, bookId)).toEqual(before);
        // The retry posts once, under the same event id.
        const retried = await postErpSourceEvent(owner, bookId, input);
        expect(retried).toEqual(expect.objectContaining({ status: 'POSTED', replayed: false }));
        expect((await postErpSourceEvent(owner, bookId, input)).id).toBe(retried.id);
        // A manual posting crashes too, and is posted again from its draft.
        const d = await draftErpJournal(owner, bookId, { commandId: cmd(), entryDate: '2026-02-03', lines: [line('603', 'DEBIT', '7.77'), line('501', 'CREDIT', '7.77')] });
        crash.onAction = 'ERP_JOURNAL_POSTED';
        expect(await reasonOf(postErpJournal(owner, d.id, { expectedVersion: 1 }))).toBe('status-none');
        expect((await prisma.erpJournal.findUniqueOrThrow({ where: { id: d.id } })).status).toBe('DRAFT');
        await postErpJournal(owner, d.id, { expectedVersion: 1 });
        const rev = await reverseErpJournal(owner, retried.id, { commandId: cmd(), entryDate: '2026-03-01' });
        await postErpJournal(controller, rev.id, { expectedVersion: rev.version });

        // Rebuilt from the raw lines, period by period, against the trial balance.
        const periods = ['2025-12', '2026-01', '2026-02', '2026-03'];
        const rebuilt = await rawTurnover(SOLO, bookId);
        expect(await reportedTurnover(owner, bookId, periods)).toEqual(rebuilt);
        expect(Object.keys(rebuilt).sort()).toEqual([
            '2025-12|BGN|411', '2025-12|BGN|702', '2026-01|EUR|411', '2026-01|EUR|702',
            '2026-02|EUR|501', '2026-02|EUR|603', '2026-03|EUR|411', '2026-03|EUR|702',
        ]);
        // The receivable after the reversal: December's BGN item only.
        const rec = await getErpSubledgerReconciliation(owner, bookId);
        expect(rec.agrees).toBe(true);
    });
});

// ─── ERP alone, API clients, a workspace without ERP ───

describe('access', () => {
    let bookId = '';
    let journalId = '';
    let lineId = '';
    let accountId = '';
    let periodId = '';
    beforeAll(async () => {
        ({ bookId } = await openBook(SOLO, 'ACC', '200000307'));
        const owner = await ctxOf(SOLO, 'owner');
        const d = await draftErpJournal(owner, bookId, { commandId: cmd(), entryDate: '2026-01-12', memo: 'Findable memo', lines: [line('603', 'DEBIT', '4.00'), line('501', 'CREDIT', '4.00')] });
        await postErpJournal(owner, d.id, { expectedVersion: 1 });
        journalId = d.id;
        const l = await prisma.erpJournalLine.findFirstOrThrow({ where: { journalId, lineNo: 1 } });
        lineId = l.id;
        accountId = l.accountId;
        periodId = (await periodOf(owner, bookId, '2025-12')).id;
    });

    it('runs with ERP alone: the reports answer, CRM and GRC do not, and the shared search finds no ledger row', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        expect(owner.heldModules).toEqual(['ERP']);
        expect((await call(trialBalanceRoute.GET, 'GET', `/api/t/${SOLO}/erp/books/${bookId}/trial-balance`, SOLO, undefined, { bookId })).status).toBe(200);
        expect((await call(reconciliationRoute.GET, 'GET', `/api/t/${SOLO}/erp/books/${bookId}/subledger-reconciliation`, SOLO, undefined, { bookId })).status).toBe(200);
        expect((await call(ledgerRoute.GET, 'GET', `/api/t/${SOLO}/erp/accounts/${accountId}/ledger`, SOLO, undefined, { accountId })).status).toBe(200);
        expect((await call(traceRoute.GET, 'GET', `/api/t/${SOLO}/erp/journal-lines/${lineId}/trace`, SOLO, undefined, { lineId })).status).toBe(200);
        expect((await call(journalsRoute.GET, 'GET', `/api/t/${SOLO}/erp/books/${bookId}/journals`, SOLO, undefined, { bookId })).status).toBe(200);
        expect((await call(accountsRoute.GET, 'GET', `/api/t/${SOLO}/crm/accounts`, SOLO)).status).toBe(404);
        expect([403, 404]).toContain((await call(controlsRoute.GET, 'GET', `/api/t/${SOLO}/controls`, SOLO)).status);
        const search = await call(searchRoute.GET, 'GET', `/api/t/${SOLO}/search?q=Findable`, SOLO);
        expect(search.status).toBe(200);
        expect((search.json as { hits: unknown[] }).hits).toEqual([]);
    });

    it('lets a `*` API key read the books and never write them', async () => {
        const body = { commandId: cmd(), entryDate: '2026-01-13', lines: [line('603', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')] };
        const writes = [
            await call(journalsRoute.POST, 'POST', `/api/t/${SOLO}/erp/books/${bookId}/journals`, SOLO, body, { bookId }),
            await call(postRoute.POST, 'POST', `/api/t/${SOLO}/erp/journals/${journalId}/post`, SOLO, { expectedVersion: 1 }, { journalId }),
            await call(reversalRoute.POST, 'POST', `/api/t/${SOLO}/erp/journals/${journalId}/reversal`, SOLO, { commandId: cmd(), entryDate: '2026-01-14' }, { journalId }),
            await call(closeRoute.POST, 'POST', `/api/t/${SOLO}/erp/periods/${periodId}/close`, SOLO, { expectedVersion: 1 }, { periodId }),
        ];
        expect(writes.map((w) => [w.status, w.reason])).toEqual(Array.from({ length: 4 }, () => [403, 'ERP_PERSON_REQUIRED']));
        expect(await prisma.erpJournal.count({ where: { bookId } })).toBe(1);
        expect((await prisma.erpFiscalPeriod.findUniqueOrThrow({ where: { id: periodId } })).status).toBe('OPEN');
    });

    it('answers nothing in a workspace without ERP, nor across workspaces', async () => {
        const urls: Array<[unknown, string, Record<string, string>]> = [
            [trialBalanceRoute.GET, `/erp/books/${bookId}/trial-balance`, { bookId }],
            [reconciliationRoute.GET, `/erp/books/${bookId}/subledger-reconciliation`, { bookId }],
            [ledgerRoute.GET, `/erp/accounts/${accountId}/ledger`, { accountId }],
            [traceRoute.GET, `/erp/journal-lines/${lineId}/trace`, { lineId }],
            [journalsRoute.GET, `/erp/books/${bookId}/journals`, { bookId }],
        ];
        for (const [handler, url, params] of urls) {
            expect((await call(handler, 'GET', `/api/t/${NOERP}${url}`, NOERP, undefined, params)).status).toBe(404);
            expect((await call(handler, 'GET', `/api/t/${OTHER}${url}`, OTHER, undefined, params)).status).toBe(404);
        }
        expect(await reasonOf(getErpTrialBalance(await ctxOf(NOERP, 'owner'), bookId))).toBe('MODULE_NOT_GRANTED');
    });

    it('refuses at once after a demotion, a revoked key or a withdrawn grant', async () => {
        const clerk = await ctxOf(OTHER, 'clerk');
        const { bookId: otherBook } = await openBook(OTHER, 'OTH', '200000308');
        await draftErpJournal(clerk, otherBook, { commandId: cmd(), entryDate: '2026-01-12', lines: [line('603', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')] });
        await prisma.tenantMembership.updateMany({ where: { tenantId: OTHER, userId: users.clerk }, data: { role: Role.READER } });
        expect(await reasonOf(draftErpJournal(await ctxOf(OTHER, 'clerk'), otherBook, { commandId: cmd(), entryDate: '2026-01-12', lines: [line('603', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')] })))
            .toBe('ERP_ACCOUNTING_MANAGE_REQUIRED');
        // The reader may still read.
        expect((await getErpTrialBalance(await ctxOf(OTHER, 'clerk'), otherBook)).currencies).toEqual([]);
        await prisma.tenantApiKey.updateMany({ where: { tenantId: OTHER }, data: { revokedAt: new Date() } });
        expect((await call(trialBalanceRoute.GET, 'GET', `/api/t/${OTHER}/erp/books/${otherBook}/trial-balance`, OTHER, undefined, { bookId: otherBook })).status).toBe(401);
        await prisma.organizationModuleGrant.updateMany({ where: { organizationId: orgIds[OTHER], module: 'ERP' }, data: { revokedAt: new Date() } });
        const withdrawn = await ctxOf(OTHER, 'owner');
        expect(withdrawn.heldModules).not.toContain('ERP');
        expect(await reasonOf(getErpTrialBalance(withdrawn, otherBook))).not.toBe('resolved');
        // The books themselves stay.
        expect(await prisma.erpJournal.count({ where: { tenantId: OTHER } })).toBe(1);
    });
});

// ─── Recovery, in isolation ───

describe('recovery', () => {
    it('pauses posting, keeps closed periods and the source ledger, corrects by an approved reversal, then resumes', async () => {
        const owner = await ctxOf(SOLO, 'owner');
        const controller = await ctxOf(SOLO, 'controller');
        const { bookId } = await openBook(SOLO, 'REC', '200000309');
        const customerId = (await createErpCustomer(owner, { legalName: 'Recovery Customer AD', countryCode: 'BG' })).id;
        await postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'REC-DEC', entryDate: '2025-12-10' }));
        const dec = await periodOf(owner, bookId, '2025-12');
        await lockPeriodForTest(prisma, dec.id, controller.userId as string);
        const wrong = await postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'REC-JAN', entryDate: '2026-01-10' }));
        const closedTb = await getErpTrialBalance(owner, bookId, { from: '2025-12', to: '2025-12' });
        const sources = await prisma.erpSourceEvent.findMany({ where: { bookId }, orderBy: { id: 'asc' } });

        // 1. Pause: nothing new posts, by hand or by source; drafts and reads go on.
        brake.active = false;
        const pending = await draftErpJournal(owner, bookId, { commandId: cmd(), entryDate: '2026-01-11', lines: [line('603', 'DEBIT', '1.00'), line('501', 'CREDIT', '1.00')] });
        expect(await reasonOf(postErpJournal(owner, pending.id, { expectedVersion: 1 }))).toBe('ERP_POSTING_PAUSED');
        expect(await reasonOf(postErpSourceEvent(owner, bookId, sale(bookId, customerId, { sourceId: 'REC-NEW' })))).toBe('ERP_POSTING_PAUSED');
        // 2. Rebuild: the read model is the lines themselves, and agrees.
        expect(await reportedTurnover(owner, bookId, ['2025-12', '2026-01'])).toEqual(await rawTurnover(SOLO, bookId));
        // The correction is drafted while paused, and cannot post until resumed.
        const reversal = await reverseErpJournal(owner, wrong.id, { commandId: cmd(), entryDate: '2026-01-12' });
        expect(await reasonOf(postErpJournal(controller, reversal.id, { expectedVersion: reversal.version }))).toBe('ERP_POSTING_PAUSED');
        // 3. Resume and correct by the approved reversal.
        brake.active = true;
        await postErpJournal(controller, reversal.id, { expectedVersion: reversal.version });
        await postErpJournal(owner, pending.id, { expectedVersion: 1 });
        // The closed period's report and the source ledger are untouched.
        expect(await getErpTrialBalance(owner, bookId, { from: '2025-12', to: '2025-12' })).toEqual({ ...closedTb, postingActive: true });
        const after = await prisma.erpSourceEvent.findMany({ where: { bookId, id: { in: sources.map((s) => s.id) } }, orderBy: { id: 'asc' } });
        expect(after).toEqual(sources);
        expect((await getErpSubledgerReconciliation(owner, bookId)).agrees).toBe(true);
    });
});

// ─── The boundaries ───

describe('the boundaries', () => {
    it('adds no second app, reads no CRM code, grants nothing, calls out nowhere and makes no video', () => {
        const files = repoRelativeFiles();
        expect(files.filter((f) => /(^|\/)next\.config\.(js|mjs|ts|cjs)$/.test(f))).toEqual(['next.config.js']);
        const ERP = /^(src\/lib\/erp\/|src\/app-layer\/usecases\/erp\/|src\/app-layer\/schemas\/erp\/|src\/app\/api\/t\/\[tenantSlug\]\/erp\/)/;
        const scanned = files.filter((f) => ERP.test(f) && /\.(ts|tsx)$/.test(f));
        expect(scanned.length).toBeGreaterThan(40);
        const findings: string[] = [];
        for (const f of scanned) {
            const src = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
            // A screen may call its own API: CRM's rule (crm-sales-review).
            const browserSide = src.includes("'use client'") || /-ui\.ts$/.test(f);
            // CRM's published contract is the one thing of CRM's that ERP may read.
            const crmReads = (src.match(/from '@\/[^']*\bcrm\b[^']*'/gi) ?? []).filter((i) => !i.startsWith("from '@/lib/modules/crm/contract/"));
            if (crmReads.length > 0) findings.push(`crm ${f}`);
            if (/(organizationModuleGrant|tenantModuleOptOut)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\b/.test(src)) findings.push(`grant ${f}`);
            if (!browserSide && /\bfetch\(/.test(src)) findings.push(`fetch ${f}`);
            // An XML namespace is a name at www.w3.org, never an address the code reads.
            if ([...withoutNamedAddresses(f, src).matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].some(([, host]) => host !== 'www.w3.org')) findings.push(`url ${f}`);
            if (/\b(video|youtube|vimeo|ffmpeg|webrtc)\b/i.test(src)) findings.push(`video ${f}`);
        }
        expect(findings).toEqual([]);
    });
});
