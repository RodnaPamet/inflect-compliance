/**
 * P24.H review: DOES A PAY, A PERSON OR AN ILLNESS LEAVE THE FILINGS, AND DO
 * THE FILINGS OUTLAST WHAT HAPPENS AROUND THEM? Against the real database,
 * through the real handlers; every value is made up.
 *
 * A month is filed at НАП and disputed, a sick note is filed at НОИ, and the
 * amounts of both are asked for payment. Then the names, numbers, notes and
 * amounts are looked for everywhere else, each stored row is changed behind
 * the product's back, both keys are rotated, somebody is erased and the
 * workspace is purged.
 */
import http from 'http';
import https from 'https';
import { randomUUID } from 'crypto';
import pino from 'pino';
import { Role, type PrismaClient } from '@prisma/client';
import { prismaTestClient } from '../helpers/db';
import { elapseDekHold } from '../helpers/dek-rotation';
import { session } from '../helpers/erp-hr-routes';
import { asDate } from '../helpers/erp-hr-fixtures';
import { FILING_ROUTES, askFiling, filingRouteName, loadFilingHandlers } from '../helpers/erp-declaration-routes';
import { writeAs } from '../helpers/erp-declaration-review';
import { openFilingWorld, type FilingWorld } from '../helpers/erp-declaration-world';
import { exportedWithoutKeys } from '../helpers/erp-owner-export';
import type { RequestContext } from '@/app-layer/types';
import { __resetAuditStreamForTests, __setStreamPost, __setTenantStreamConfigResolver, flushAllAuditStreams } from '@/app-layer/events/audit-stream';
import { eraseUser, ErasureBlockedError } from '@/app-layer/jobs/dsar-erasure';
import { runKeyRotation } from '@/app-layer/jobs/key-rotation';
import { runTenantDekRotation } from '@/app-layer/jobs/tenant-dek-rotation';
import { exportTenantData } from '@/app-layer/services/export-service';
import { listAuditLogPage } from '@/app-layer/usecases/auditLog';
import { generatePushableEvents } from '@/app-layer/usecases/calendar-push-generate';
import { getComplianceCalendarEvents } from '@/app-layer/usecases/compliance-calendar';
import { searchCrm } from '@/app-layer/usecases/crm/search';
import { getDashboardData, getDashboardRecentActivity } from '@/app-layer/usecases/dashboard';
import { getErpBankOverview } from '@/app-layer/usecases/erp/bank-reconciliation';
import { readErpCashForecast } from '@/app-layer/usecases/erp/cash-forecast';
import { listErpPaymentBatches, readErpPaymentBatch } from '@/app-layer/usecases/erp/payment-batches';
import { getErpPaymentObligation, listErpPaymentObligations } from '@/app-layer/usecases/erp/payment-obligations';
import { listErpPayees } from '@/app-layer/usecases/erp/payment-payees';
import { listMyNotifications } from '@/app-layer/usecases/notification';
import { getUnifiedSearch } from '@/app-layer/usecases/search';
import { getTaskMetrics, listTasks } from '@/app-layer/usecases/task';
import { purgeSoftDeletedTenants } from '@/app-layer/usecases/tenant-purge';
import { READ_TOOLS } from '@/lib/mcp/tools/registry';
import { ERP_AGENT_TOOLS } from '@/lib/modules/erp/agent-tools';
import { pinoInstance } from '@/lib/observability/logger';
import { ENCRYPTED_FIELDS } from '@/lib/security/encrypted-fields';
import { _resetKeyCache, decryptField, decryptWithKey, encryptField, encryptWithKey } from '@/lib/security/encryption';
import { _resetTenantDekCache, ensureTenantDek, getTenantDek, rotateTenantDek } from '@/lib/security/tenant-key-manager';

jest.mock('@/lib/auth', () => ({
    __esModule: true,
    ...jest.requireActual('@/lib/auth'),
    getSessionOrThrow: async () => ({ ...session, email: '', role: 'READER' }),
}));
jest.mock('@/lib/erp/declarations/brakes', () => require('../helpers/erp-declaration-brakes').mockedBrakes());
const mockEnqueue = jest.fn(async (..._args: unknown[]) => ({ id: 'job' }));
jest.mock('@/app-layer/jobs/queue', () => ({
    ...jest.requireActual('@/app-layer/jobs/queue'),
    enqueue: (...args: unknown[]) => mockEnqueue(...args),
}));

const prisma: PrismaClient = prismaTestClient();
jest.setTimeout(300_000);

/** What the filings keep for fifty years. */
const KEPT = [
    'ErpDeclaration', 'ErpDeclarationAttempt', 'ErpDeclarationAttemptEvent', 'ErpDeclarationColumn', 'ErpDeclarationDispute', 'ErpDeclarationEmployerDetail', 'ErpDeclarationLiability',
    'ErpDeclarationProtocol', 'ErpDeclarationRecord', 'ErpInsuredPersonDetail', 'ErpNoiCertificate', 'ErpNoiMandate', 'ErpOfficialFile', 'ErpSickDocument',
] as const;
const FIELDS = Object.entries(ENCRYPTED_FIELDS).filter(([m]) => (KEPT as readonly string[]).includes(m)).flatMap(([model, fields]) => fields.map((field) => ({ model, field })));
const EVERY = ['erp.payroll_view', 'erp.medical_view', 'erp.bank_view', 'erp.treasury_view'];

const asText = (value: unknown) => JSON.stringify(value, (_k, v: unknown) => (typeof v === 'bigint' ? String(v) : v)) ?? '';
async function answerOf(act: () => Promise<unknown>): Promise<string> {
    try {
        return asText(await act());
    } catch (err) {
        const e = err as { message?: string; stack?: string; details?: unknown };
        return `${e.message} ${e.stack} ${asText(e.details ?? {})}`;
    }
}

const logged: string[] = [];
const streamed: string[] = [];
const dialled: string[] = [];
const streamSym = pino.symbols.streamSym as unknown as symbol;
const holder = pinoInstance as unknown as Record<symbol, unknown>;
const [formerStream, formerLevel] = [holder[streamSym], pinoInstance.level];

const worlds: FilingWorld[] = [];
interface Opened { readonly w: FilingWorld; readonly boss: string }
async function open(label: string, serial: number): Promise<Opened> {
    let boss = '';
    const w = await openFilingWorld(prisma, label, serial, async (s) => {
        boss = await s.w.shop.ws.addMember('boss', Role.OWNER);
        await prisma.tenantMembership.updateMany({ where: { tenantId: s.w.tenantId, userId: boss }, data: { restrictedAccess: EVERY } });
        return boss;
    });
    worlds.push(w);
    return { w, boss };
}
/** Which planted words a text holds, spelled as they are or escaped as JSON. */
const wordsIn = (w: FilingWorld, text: string) => w.planted.filter((p) => text.includes(p) || text.includes(JSON.stringify(p).slice(1, -1)));
/** Each amount as a person or a program would write it, standing by itself. */
const amountsIn = (text: string, minors: readonly number[]) => minors.filter((m) => {
    const [whole, cents] = [Math.floor(m / 100), String(m % 100).padStart(2, '0')];
    return new RegExp(`(?<![\\d.])(?:${m}|${whole}[.,]${cents})(?![\\d])`).test(text);
});
const rowsOf = async (tenantId: string) => Object.fromEntries(await Promise.all(KEPT.map(async (t) => [
    t, (await prisma.$queryRawUnsafe<Array<{ row: string }>>(`SELECT to_jsonb(x)::text AS row FROM "${t}" x WHERE "tenantId" = $1 ORDER BY "id"`, tenantId)).map((r) => r.row),
] as const)));
/** Without who did it: people's display names are the Platform's, erased and re-keyed by its own jobs. */
const stable = (text: string) => text.replace(/"(\w*ByName|signerName|preparedBy|submittedBy|decidedBy|openedBy|closedBy|recordedBy|statedBy|ownerName)":(null|"[^"]*")/g, '"$1":-')
    .replace(/"owners":\[[^\]]*\]/g, '"owners":-');
/** Every read of the filings, by somebody holding every key. */
async function readAll({ w, boss }: Opened): Promise<string> {
    const out: string[] = [];
    for (const r of FILING_ROUTES.filter((x) => x.method === 'GET')) {
        const a = await askFiling(boss, w.slug, r, w.ids);
        expect([filingRouteName(r), r.path.endsWith('/file') ? 409 : 200]).toEqual([filingRouteName(r), a.status]);
        out.push(`${filingRouteName(r)} ${a.text.replace(/"requestId":"[^"]*"/, '')}`);
    }
    return out.join('\n');
}

let one: Opened;
/** Every single person's own amounts: gross, base, net. Nobody but payroll is told one. */
let theirs: number[] = [];
let batches: string[] = [];

beforeAll(async () => {
    await loadFilingHandlers();
    pinoInstance.level = 'trace';
    holder[streamSym] = { write: (line: string) => void logged.push(line) };
    for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
        jest.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')));
    }
    const refuse = (how: string) => (...args: unknown[]): never => {
        dialled.push(`${how} ${String(args[0])}`);
        throw new Error('No network here');
    };
    jest.spyOn(globalThis, 'fetch').mockImplementation(refuse('fetch') as never);
    for (const [name, lib] of [['http', http], ['https', https]] as const) {
        jest.spyOn(lib, 'request').mockImplementation(refuse(`${name}.request`) as never);
        jest.spyOn(lib, 'get').mockImplementation(refuse(`${name}.get`) as never);
    }
    __setStreamPost(async (_url, body) => {
        streamed.push(body);
        return { ok: true, status: 200 };
    });
    __setTenantStreamConfigResolver(async () => ({ url: 'https://siem.example.test', secret: 'synthetic' }));
    one = await open('filingprivacy', 611);
    const { s, ids, slug } = one.w;
    const instructions = await prisma.erpPaymentObligation.findMany({ where: { tenantId: slug, obligationSource: 'SALARY_INSTRUCTION' } });
    expect(instructions).toHaveLength(4);
    theirs = [...new Set(instructions.map((o) => o.amountMinor))];
    // Both kinds of amount in a batch: the taxes and the salaries.
    for (const o of instructions) await s.w.approve(o.id);
    batches = [(await s.w.draft('PAYROLL', instructions.map((o) => o.id))).id];
    expect(ids.runId).toBeTruthy();
});
afterAll(async () => {
    holder[streamSym] = formerStream;
    pinoInstance.level = formerLevel;
    jest.restoreAllMocks();
    __setTenantStreamConfigResolver(null);
    __setStreamPost(null);
    __resetAuditStreamForTests();
    for (const w of worlds.reverse()) {
        await prisma.taskReminder.deleteMany({ where: { tenantId: w.slug } });
        await w.close();
    }
    await prisma.$disconnect();
});

describe('what the filings know', () => {
    it('was planted: somebody with every key reads it', async () => {
        const text = await readAll(one);
        for (const word of ['Quillara Boss Vandermeer', 'OKONJOVSKI', one.w.egn, 'Marzipan', 'TANGERINE', 'MARMALADE', 'Quarrelsome']) expect([word, text.includes(word)]).toEqual([word, true]);
        expect(amountsIn(text, theirs)).toEqual(theirs);
    });

    it('is told to nobody who pays without the payroll key, wherever an amount is read', async () => {
        const { s, ids, slug } = one.w;
        const { blind } = s.w;
        const amounts = await prisma.erpPaymentObligation.findMany({ where: { tenantId: slug } });
        const read: Record<string, unknown> = {
            obligations: await listErpPaymentObligations(blind, ids.bookId, { limit: 100 }),
            each: await Promise.all(amounts.map((o) => getErpPaymentObligation(blind, o.id))),
            batches: await listErpPaymentBatches(blind, ids.bookId, { limit: 100 }),
            batch: await Promise.all(batches.map((id) => readErpPaymentBatch(blind, id))),
            payees: await listErpPayees(blind, ids.bookId, {}),
            forecast: await readErpCashForecast(blind, ids.bookId, { days: 120 }),
            bank: await getErpBankOverview(blind, ids.bookId, {}),
        };
        for (const [what, value] of Object.entries(read)) expect([what, wordsIn(one.w, asText(value)), amountsIn(asText(value), theirs)]).toEqual([what, [], []]);
        for (const [what, value] of Object.entries(read)) expect([what, asText(value).includes(ids.employmentId)]).toEqual([what, false]);
    });

    it('is on no shared surface, whoever looks', async () => {
        const { s, ids, slug } = one.w;
        const { ws } = s.w.shop;
        const readers = [one.boss, s.w.blind.userId as string, await ws.addMember('plain', Role.OWNER), await ws.addMember('auditor', Role.AUDITOR), await ws.addMember('reader', Role.READER)];
        const range = { from: asDate('2026-06-01'), to: asDate('2027-03-31') };
        const surfaces: Record<string, (ctx: RequestContext) => Promise<unknown>> = {
            calendar: (ctx) => getComplianceCalendarEvents(ctx, range), calendarPush: (ctx) => generatePushableEvents({ tenantId: ctx.tenantId, userId: ctx.userId as string }),
            tasks: (ctx) => listTasks(ctx, {}), taskMetrics: getTaskMetrics, bell: (ctx) => listMyNotifications(ctx),
            dashboard: (ctx) => getDashboardData(ctx), activity: (ctx) => getDashboardRecentActivity(ctx), trail: (ctx) => listAuditLogPage(ctx),
        };
        for (const q of ['Okonjo', 'Quillara Boss Vandermeer', one.w.egn, 'E2026', 'declaration', 'sickness', 'SYN-FILED', ids.declarationId, ids.certificateId]) {
            surfaces[`search ${q}`] = async (ctx) => (await getUnifiedSearch(ctx, q)).hits;
            surfaces[`crm search ${q}`] = async (ctx) => ({ ...(await searchCrm(ctx, q)), query: '' });
        }
        const answered = new Set<string>();
        for (const as of readers) {
            const ctx = await ws.ctxOf(as);
            for (const [surface, act] of Object.entries(surfaces)) {
                const text = await answerOf(act.bind(null, ctx));
                if (!text.includes('\n    at ')) answered.add(surface);
                expect([surface, wordsIn(one.w, text), amountsIn(text, theirs)]).toEqual([surface, [], []]);
            }
        }
        expect(['calendar', 'calendarPush', 'tasks', 'bell', 'dashboard', 'trail', 'search declaration'].filter((x) => !answered.has(x))).toEqual([]);
        // The owner's export gives an Owner without the keys none of it either.
        const exported = await exportedWithoutKeys(await ws.ctxOf(await ws.addMember('exporter', Role.OWNER)));
        expect([wordsIn(one.w, exported), amountsIn(exported, theirs)]).toEqual([[], []]);
        const bundle = asText(await exportTenantData({ tenantId: slug }));
        expect([bundle.length > 2, wordsIn(one.w, bundle), amountsIn(bundle, theirs)]).toEqual([true, [], []]);
        expect([...ERP_AGENT_TOOLS, ...READ_TOOLS].map((t) => t.name).filter((n) => /declar|filing|certific|sick|benefit|insur/i.test(n) && !n.includes('recertification'))).toEqual([]);
    });

    it('is in no audit row, log line, streamed event or notice, whatever was refused', async () => {
        const { s, slug, ids } = one.w;
        // Every write is refused once more, so every refusal is in the log too.
        for (const as of [one.boss, s.w.blind.userId as string]) for (const r of FILING_ROUTES) await askFiling(as, slug, r, ids);
        await flushAllAuditStreams();
        const trail = asText(await prisma.auditLog.findMany({ where: { tenantId: slug } }));
        for (const action of ['ERP_DECLARATION_PREPARED', 'ERP_DECLARATION_APPROVED', 'ERP_BENEFIT_DOCUMENT_RECORDED', 'ERP_PAYMENT_OBLIGATION_CREATED', 'AUTHZ_DENIED']) expect([action, trail.includes(action)]).toEqual([action, true]);
        expect(logged.length).toBeGreaterThan(50);
        expect(streamed.join('')).toContain('ERP_DECLARATION_APPROVED');
        const seen = { trail, log: logged.join('\n'), stream: streamed.join('\n') };
        for (const [where, text] of Object.entries(seen)) expect([where, wordsIn(one.w, text), amountsIn(text, theirs)]).toEqual([where, [], []]);
        // Nor the digest of a row: two equal ones would say two equal pays, and a note number can be guessed.
        const mine = { where: { tenantId: slug } };
        const digests = [
            ...(await prisma.erpDeclarationRecord.findMany(mine)).flatMap((r) => [r.recordHash, r.recordKeyHash]),
            ...(await prisma.erpSickDocument.findMany(mine)).flatMap((d) => [d.sickNumberHash, d.sickDocumentHash]),
        ];
        expect(digests.length).toBeGreaterThan(5);
        for (const [where, text] of Object.entries(seen)) expect([where, digests.filter((d) => text.includes(d))]).toEqual([where, []]);
        expect(await Promise.all([prisma.notification.count(mine), prisma.notificationOutbox.count(mine), prisma.moduleOutboxEvent.count(mine)])).toEqual([0, 0, 0]);
        expect([dialled, mockEnqueue.mock.calls]).toEqual([[], []]);
    });

    it('is in no table of the filings in the clear', async () => {
        const { slug } = one.w;
        const holds: Array<[string, string[]]> = [];
        for (const [table, rows] of Object.entries(await rowsOf(slug))) {
            const text = rows.join('\n');
            expect([table, rows.length > 0]).toEqual([table, true]);
            const found = wordsIn(one.w, text);
            if (found.length > 0 || amountsIn(text, theirs).length > 0) holds.push([table, [...found, ...amountsIn(text, theirs).map(String)]]);
        }
        expect(holds).toEqual([['ErpSickDocument', ['SICK_NOTE']]]);
        for (const { at, value } of await ciphertexts(slug)) expect([at, /^v[12]:/.test(value)]).toEqual([at, true]);
        // Every encrypted column holds something here, so each was looked at.
        expect([...new Set((await ciphertexts(slug)).map((c) => c.at))].sort()).toEqual(FIELDS.map((f) => `${f.model}.${f.field}`).sort());
    });
});

async function ciphertexts(tenantId: string) {
    const all: Array<{ at: string; id: string; value: string }> = [];
    for (const { model, field } of FIELDS) {
        const rows = await prisma.$queryRawUnsafe<Array<{ id: string; value: string }>>(`SELECT "id", "${field}" AS value FROM "${model}" WHERE "tenantId" = $1 AND "${field}" IS NOT NULL ORDER BY "id"`, tenantId);
        all.push(...rows.map((r) => ({ at: `${model}.${field}`, ...r })));
    }
    return all;
}

describe('the rows themselves', () => {
    it('no stored text is replaced, emptied or moved along with a re-wrap, by either role', async () => {
        const { slug } = one.w;
        const taken: string[] = [];
        for (const { model, field } of FIELDS) {
            const [row] = await prisma.$queryRawUnsafe<Array<{ id: string }>>(`SELECT "id" FROM "${model}" WHERE "tenantId" = $1 AND "${field}" IS NOT NULL LIMIT 1`, slug);
            const at = `WHERE "id" = '${row.id}'`;
            for (const as of ['owner', 'app_user'] as const) {
                for (const change of [`"${field}" = 'plain'`, `"${field}" = NULL`, `"${field}" = 'v2:next', "tenantId" = 'elsewhere'`, `"${field}" = 'v2:next', "createdAt" = now()`, ...(as === 'app_user' ? [`"${field}" = 'v2:next'`] : [])]) {
                    const said = await writeAs(prisma, slug, `UPDATE "${model}" SET ${change} ${at}`, as);
                    if (said.startsWith('changed')) taken.push(`${as} ${model} ${change}`);
                }
            }
        }
        expect(taken).toEqual([]);
    });

    it('nothing of a filing is deleted by the product\'s own role', async () => {
        const { slug } = one.w;
        for (const table of KEPT) expect([table, await writeAs(prisma, slug, `DELETE FROM "${table}" WHERE "tenantId" = '${slug}'`, 'app_user')]).toEqual([table, expect.not.stringMatching(/^changed/)]);
    });
});

describe('the workspace\'s keys are changed', () => {
    const NAMES = ['DATA_ENCRYPTION_KEY', 'DATA_ENCRYPTION_KEY_PREVIOUS', 'LOOKUP_HASH_KEY', 'DERIVED_SUBKEY_KEY'] as const;
    const saved = Object.fromEntries(NAMES.map((n) => [n, process.env[n]]));
    const put = (name: string, value: string | undefined) => {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    };
    const useKeys = (primary: string | undefined, previous?: string) => {
        put('DATA_ENCRYPTION_KEY', primary);
        put('DATA_ENCRYPTION_KEY_PREVIOUS', previous);
        _resetKeyCache();
        _resetTenantDekCache();
    };
    afterEach(() => {
        for (const n of NAMES) put(n, saved[n]);
        _resetKeyCache();
        _resetTenantDekCache();
    });
    /** Seal every value again, past the guards: where a rotation starts from. */
    async function sealAll(tenantId: string, under: 'v1' | 'v2') {
        const dek = await getTenantDek(tenantId);
        for (const { at, id, value } of await ciphertexts(tenantId)) {
            const [model, field] = at.split('.');
            const text = value.startsWith('v2:') ? decryptWithKey(dek, value) : decryptField(value);
            await prisma.$transaction([
                prisma.$executeRawUnsafe(`ALTER TABLE "${model}" DISABLE TRIGGER USER`),
                prisma.$executeRawUnsafe(`UPDATE "${model}" SET "${field}" = $1 WHERE "id" = $2`, under === 'v2' ? encryptWithKey(dek, text) : encryptField(text), id),
                prisma.$executeRawUnsafe(`ALTER TABLE "${model}" ENABLE TRIGGER USER`),
            ]);
        }
    }
    /** The rows without what is encrypted in them: nothing else may move. */
    const plainOf = async (tenantId: string) => Object.fromEntries(Object.entries(await rowsOf(tenantId)).map(([table, held]) => [table, held.map((row) => {
        const r = JSON.parse(row) as Record<string, unknown>;
        for (const f of FIELDS) if (f.model === table) delete r[f.field];
        return r;
    })]));

    it('the workspace\'s own key: every column of every row moves, and says the same', async () => {
        const { slug } = one.w;
        await ensureTenantDek(slug);
        await sealAll(slug, 'v2');
        const [before, said, plain] = [await ciphertexts(slug), await readAll(one), await plainOf(slug)];
        await rotateTenantDek({ tenantId: slug, initiatedByUserId: one.boss });
        await elapseDekHold(prisma, slug);
        expect(await runTenantDekRotation({ tenantId: slug, initiatedByUserId: one.boss })).toMatchObject({ totalErrors: 0, previousEncryptedDekCleared: true });
        const after = await ciphertexts(slug);
        expect(after.map((c) => [c.at, c.id])).toEqual(before.map((c) => [c.at, c.id]));
        expect(after.filter((c, i) => c.value === before[i].value || !c.value.startsWith('v2:')).map((c) => c.at)).toEqual([]);
        expect(await plainOf(slug)).toEqual(plain);
        _resetTenantDekCache();
        expect(await readAll(one)).toBe(said);
    });

    it('the master key: values still under it move, and read once the old one is gone', async () => {
        const oldKey = saved.DATA_ENCRYPTION_KEY ?? `${randomUUID()}${randomUUID()}`;
        put('LOOKUP_HASH_KEY', saved.LOOKUP_HASH_KEY ?? oldKey);
        put('DERIVED_SUBKEY_KEY', saved.DERIVED_SUBKEY_KEY ?? oldKey);
        useKeys(oldKey);
        const two = await open('filingkek', 621);
        const { slug } = two.w;
        const said = stable(await readAll(two));
        await sealAll(slug, 'v1');
        const [before, plain] = [await ciphertexts(slug), await plainOf(slug)];
        expect(before.filter((c) => !c.value.startsWith('v1:'))).toEqual([]);
        const newKey = `${randomUUID()}${randomUUID()}`;
        useKeys(newKey, oldKey);
        const run = await runKeyRotation({ tenantId: slug, initiatedByUserId: two.boss });
        expect(run.perField.filter((f) => f.errors > 0)).toEqual([]);
        const after = await ciphertexts(slug);
        expect(after.filter((c, i) => c.value === before[i].value).map((c) => c.at)).toEqual([]);
        expect(await plainOf(slug)).toEqual(plain);
        useKeys(newKey);
        expect(stable(await readAll(two))).toBe(said);
    });
});

describe('people leave, and then the workspace does', () => {
    it('erasing the person the filings are about, and those who made them, changes no filing', async () => {
        const three = await open('filingerase', 631);
        const { w: { s, slug, ids }, boss } = three;
        const erase = (userId: string) => eraseUser(userId, { db: prisma as never, afterCommit: async () => undefined });
        const subject = await s.w.shop.ws.addMember('subject', Role.READER);
        const e = await prisma.erpEmployment.findUniqueOrThrow({ where: { id: ids.employmentId } });
        await prisma.erpEmployment.update({ where: { id: e.id }, data: { accountUserId: subject, version: e.version + 1 } });
        const [rows, said] = [await rowsOf(slug), await readAll(three)];
        await prisma.tenantMembership.deleteMany({ where: { userId: subject } });
        expect(await erase(subject)).toMatchObject({ employmentRecordsRestricted: 1, userDeleted: true });
        expect(await rowsOf(slug)).toEqual(rows);
        // The restriction marks the person, and takes nothing out of what was filed about them.
        const after = await readAll(three);
        for (const word of ['OKONJOVSKI', three.w.egn, 'TANGERINE']) expect([word, after.includes(word), said.includes(word)]).toEqual([word, true, true]);

        const makers = [s.w.clerk.userId as string, s.w.approver.userId as string];
        await prisma.tenantMembership.deleteMany({ where: { userId: { in: makers } } });
        for (const userId of makers) {
            const held = await erase(userId).then(() => [], (err: unknown) => (err instanceof ErasureBlockedError ? err.blockers.map((b) => `${b.table}.${b.column}`) : [String(err)]));
            expect(held.filter((b) => KEPT.some((k) => b.startsWith(k)))).toEqual([]);
        }
        expect(await rowsOf(slug)).toEqual(rows);
        expect(await prisma.erpPaymentObligation.count({ where: { tenantId: slug, obligationSource: 'PAYROLL_DECLARATION' } })).toBeGreaterThan(0);
        expect((await askFiling(boss, slug, FILING_ROUTES.find((r) => r.path === 'declarations/[declarationId]' && r.method === 'GET')!, ids)).status).toBe(200);
    });

    it('a purge keeps every row, readable with the workspace\'s key, and a second one finds nothing', async () => {
        const { slug } = one.w;
        const rows = await rowsOf(slug);
        await prisma.tenant.update({ where: { id: slug }, data: { deletedAt: new Date(Date.now() - 100 * 86_400_000) } });
        const [purged] = await purgeSoftDeletedTenants({ tenantId: slug });
        expect(purged.totalRows).toBeGreaterThan(0);
        expect(Object.keys(purged.deleted).filter((k) => k.startsWith('Erp'))).toEqual([]);
        expect(await rowsOf(slug)).toEqual(rows);
        _resetTenantDekCache();
        const dek = await getTenantDek(slug);
        for (const c of await ciphertexts(slug)) expect([c.at, (c.value.startsWith('v2:') ? decryptWithKey(dek, c.value) : decryptField(c.value)).length > 0]).toEqual([c.at, true]);
        const [again] = await purgeSoftDeletedTenants({ tenantId: slug });
        expect(again?.totalRows ?? 0).toBe(0);
    });
});
