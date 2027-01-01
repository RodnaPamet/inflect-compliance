/**
 * A large month end of ERP, and what a neighbour feels of it (Inflect
 * Business P27). Synthetic rows on a database on THIS machine only: any other
 * host is refused. The figures are this machine's, never production's.
 *
 *   DATABASE_URL=postgresql://…@localhost:5432/… npx tsx scripts/erp-month-end-load.ts \
 *     [--invoices 2000] [--journal-lines 5000] [--movements 3000] [--payslips 100] [--keep]
 *
 * One workspace sells, keeps stock and closes; another pays its people. A few
 * rows of each kind are made by the product's own commands and copied in SQL
 * with triggers off; the month end itself runs through the usecases alone.
 * Meanwhile a second process reads GRC lists in a third workspace, as the web
 * server would beside a worker. `--journal-lines` are on top of the lines the
 * invoices post. Everything made is removed again unless `--keep` is given.
 *
 * Prints JSON: each step's time and peak memory, and the neighbour's p50 and
 * p95 before, during and in each step.
 */
import { fork, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import type { PrismaClient } from '@prisma/client';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** The month that closes, the one before it, and the pay month of the other workspace. */
const MONTH = '2026-02';
const PAY_MONTH = '2026-09';
const NEIGHBOUR = { rows: 500, page: 50, pauseMs: 20, quietMs: 10_000 } as const;
const CUSTOMERS = 10;

export interface LoadSizes {
    invoices: number;
    journalLines: number;
    movements: number;
    payslips: number;
}
export interface Read { readonly at: number; readonly ms: number }

/** The reason a database address is refused, or null when it is on this machine. */
export function localDatabaseRefusal(address: string | undefined): string | null {
    let url: URL;
    try {
        url = new URL(address ?? '');
    } catch {
        return 'Give a local database in DATABASE_URL.';
    }
    // A `host` parameter wins over the address in some clients.
    if (!LOCAL_HOSTS.has(url.hostname) || url.searchParams.has('host')) return 'This makes thousands of rows: it runs on a database on this machine only.';
    return null;
}

export function sizesOf(argv: readonly string[]): LoadSizes {
    const size = (flag: string, usual: number): number => {
        const at = argv.indexOf(flag);
        if (at < 0) return usual;
        const value = Number(argv[at + 1]);
        if (!Number.isInteger(value) || value < CUSTOMERS || value > 200_000) throw new Error(`${flag} takes a whole number from ${CUSTOMERS} to 200000.`);
        return value;
    };
    return { invoices: size('--invoices', 2_000), journalLines: size('--journal-lines', 5_000), movements: size('--movements', 3_000), payslips: size('--payslips', 100) };
}

/** Nearest rank, in milliseconds. With no reads there is no figure, never a zero. */
export function readTimes(reads: readonly Read[], from = -Infinity, to = Infinity) {
    const ms = reads.filter((r) => r.at >= from && r.at < to).map((r) => r.ms).sort((a, b) => a - b);
    const rank = (p: number) => (ms.length === 0 ? null : Math.round(ms[Math.ceil(p * ms.length) - 1] * 10) / 10);
    return { reads: ms.length, p50Ms: rank(0.5), p95Ms: rank(0.95), maxMs: rank(1) };
}

/** The most memory this process held since the last reset. Linux can start again; elsewhere it only grows. */
function resetPeakMemory(): void {
    try {
        writeFileSync('/proc/self/clear_refs', '5');
    } catch { /* not Linux */ }
}
function peakMemoryMb(): number {
    try {
        return Math.round(Number(/VmHWM:\s+(\d+)/.exec(readFileSync('/proc/self/status', 'utf8'))?.[1]) / 1024);
    } catch {
        return Math.round(process.resourceUsage().maxRSS / 1024);
    }
}

const plain = (text: string): string => {
    if (!/^[\w:.-]+$/.test(text)) throw new Error('Only plain ids are copied.');
    return `'${text}'`;
};
/** A text of the first row, and what it reads in the n-th copy. */
type Swap = readonly [from: string | null | undefined, to?: string];

/** Copy rows `copies` times. Every text swapped gets the copy's number, so ids still point at each other. */
async function copyRows(prisma: PrismaClient, table: string, ids: readonly string[], copies: number, swaps: readonly Swap[], set = `'{}'::jsonb`): Promise<void> {
    if (copies <= 0 || ids.length === 0) return;
    const row = swaps.reduce((sql, [from, to]) => (from ? `replace(${sql}, ${plain(from)}, ${to ?? `${plain(from)} || '-' || n`})` : sql), 'to_jsonb(t)::text');
    await prisma.$transaction([
        prisma.$executeRawUnsafe('SET LOCAL session_replication_role = replica'),
        prisma.$executeRawUnsafe(
            `INSERT INTO "${table}" SELECT r.* FROM generate_series(1, $1::int) n, "${table}" t, LATERAL jsonb_populate_record(NULL::"${table}", (${row})::jsonb || ${set}) r WHERE t."id" = ANY($2::text[])`,
            copies, ids,
        ),
    ], { timeout: 300_000 } as never);
}

const idsOf = (rows: ReadonlyArray<{ id: string }>) => rows.map((r) => r.id);

/** A journal with its lines, its source and its open item. */
async function copyJournal(prisma: PrismaClient, journalId: string, copies: number, base: number, swaps: readonly Swap[] = []): Promise<void> {
    const journal = await prisma.erpJournal.findUniqueOrThrow({ where: { id: journalId }, select: { commandKey: true, lines: { select: { id: true } }, openItems: { select: { id: true } }, source: { select: { id: true, eventId: true, sourceId: true } } } });
    const { source } = journal;
    const all: Swap[] = [
        [journalId], ...idsOf(journal.lines).map((id): Swap => [id]), ...idsOf(journal.openItems).map((id): Swap => [id]), [source?.id], [source?.eventId],
        [source?.sourceId === source?.eventId ? null : source?.sourceId], [journal.commandKey], ...swaps,
    ];
    await copyRows(prisma, 'ErpJournal', [journalId], copies, all, `jsonb_build_object('number', ${base} + n)`);
    await copyRows(prisma, 'ErpJournalLine', idsOf(journal.lines), copies, all);
    await copyRows(prisma, 'ErpOpenItem', idsOf(journal.openItems), copies, all);
    if (source) await copyRows(prisma, 'ErpSourceEvent', [source.id], copies, all);
}

async function lastJournal(prisma: PrismaClient, bookId: string): Promise<number> {
    return (await prisma.erpJournal.aggregate({ where: { bookId }, _max: { number: true } }))._max.number ?? 0;
}

/** Ten posted and classified invoices, one per customer, and their copies. */
async function seedSales(prisma: PrismaClient, s: ReturnType<typeof import('../tests/helpers/erp-saft-world').saftWorld>, sizes: LoadSizes) {
    const book = await s.openBook('LOAD', '999999995', ['2026-01', MONTH]);
    await s.post(book, '2026-01-02', [{ accountCode: '503', side: 'DEBIT', amount: '5000000.00' }, { accountCode: '101', side: 'CREDIT', amount: '5000000.00' }]);
    const moved = await s.post(book, `${MONTH}-20`, [{ accountCode: '504', side: 'DEBIT', amount: '100.00' }, { accountCode: '503', side: 'CREDIT', amount: '100.00' }]);
    // Made-up company numbers with a right check digit.
    const vat = ['200000803', '200000810', '200000828', '200000835', '200000842', '200000857', '200000867', '200000874', '200000881', '200000899'];
    const invoices: string[] = [];
    for (let i = 0; i < CUSTOMERS; i += 1) {
        const customer = await s.t.customer(`Load Customer ${i + 1} OOD`, 'BG', vat[i]);
        const invoice = await s.t.invoice(book, customer, `${MONTH}-${String(3 + i).padStart(2, '0')}`, 100_00 + i * 1_00);
        await s.t.classify(book, 'SALES_DOCUMENT', invoice.id, 'OUT_DOM_20');
        invoices.push(invoice.id);
    }
    await s.describeCompany(book);
    await s.describeParties(book);
    await s.mapCodes(book);
    await s.closeMonth(book, '2026-01');

    const perInvoice = Math.round(sizes.invoices / CUSTOMERS) - 1;
    const lastNumber = CUSTOMERS;
    const documents = await prisma.erpSalesDocument.findMany({ where: { id: { in: invoices } }, take: CUSTOMERS, orderBy: { number: 'asc' } });
    for (const [i, d] of documents.entries()) {
        const [source, tax] = await Promise.all([
            prisma.erpRoutedSource.findUniqueOrThrow({ where: { id: d.routedSourceId as string } }),
            prisma.erpTaxEntry.findFirstOrThrow({ where: { sourceKind: 'SALES_DOCUMENT', sourceId: d.id } }),
        ]);
        const number = `${lastNumber + i * perInvoice} + n`;
        const swaps: Swap[] = [
            [d.id], [d.commandId], [d.documentNumber, `lpad((${number})::text, 10, '0')`], [source.id], [source.eventId], [source.sourceRef], [tax.id], [tax.commandId],
        ];
        const journalBase = await lastJournal(prisma, book.bookId);
        await copyRows(prisma, 'ErpRoutedSource', [source.id], perInvoice, swaps);
        await copyRows(prisma, 'ErpSalesDocument', [d.id], perInvoice, [...swaps, [d.journalId]], `jsonb_build_object('number', ${number})`);
        await copyRows(prisma, 'ErpTaxEntry', [tax.id], perInvoice, swaps);
        await copyJournal(prisma, d.journalId as string, perInvoice, journalBase, swaps.filter(([from]) => from !== d.id));
    }
    await copyJournal(prisma, moved.id, Math.round(sizes.journalLines / 2) - 1, await lastJournal(prisma, book.bookId));
    return book;
}

/** One receipt and one dispatch of a valued item, copied two to one, each under its own number. */
async function seedStock(prisma: PrismaClient, c: import('../tests/helpers/erp-costing-fixture').CostingWorld, movements: number): Promise<void> {
    await c.policy();
    const warehouse = await c.warehouse();
    const item = await c.stock.item();
    const { movementId: receipt } = await c.received(warehouse, item.id, '10', '60');
    const { movementId: dispatch } = await c.sold(warehouse, item.id, '1');
    const rounds = Math.floor(movements / 3);
    const last = (await prisma.erpStockMovement.aggregate({ where: { warehouseId: warehouse.id }, _max: { movementNumber: true } }))._max.movementNumber ?? 0;
    for (const [i, id] of [receipt, receipt, dispatch].entries()) {
        const m = await prisma.erpStockMovement.findUniqueOrThrow({ where: { id }, select: { commandId: true, lines: { select: { id: true, costEvent: { select: { id: true } } } } } });
        const costs = m.lines.flatMap((l) => (l.costEvent ? [l.costEvent.id] : []));
        const swaps = [id, m.commandId, ...idsOf(m.lines), ...costs].map((from): Swap => [from, `${plain(from)} || '-${i}-' || n`]);
        await copyRows(prisma, 'ErpStockMovement', [id], rounds, swaps, `jsonb_build_object('movementNumber', ${last + i - 2} + n * 3)`);
        await copyRows(prisma, 'ErpStockMovementLine', idsOf(m.lines), rounds, swaps);
        await copyRows(prisma, 'ErpCostEvent', costs, rounds, swaps);
    }
}

/** A GRC workspace of its own organization, with full first pages. */
async function seedNeighbour(prisma: PrismaClient): Promise<{ tenantId: string; userId: string }> {
    const slug = `erp-load-neighbour-${randomUUID().slice(0, 8)}`;
    const org = await prisma.organization.create({ data: { name: slug, slug } });
    await prisma.tenant.create({ data: { id: slug, name: slug, slug, organizationId: org.id } });
    const { hashForLookup } = await import('@/lib/security/encryption');
    const email = `${slug}@example.test`;
    const user = await prisma.user.create({ data: { email, emailHash: hashForLookup(email), name: 'Load Neighbour' } });
    await prisma.tenantMembership.create({ data: { tenantId: slug, userId: user.id, role: 'ADMIN' } });
    const rows = Array.from({ length: NEIGHBOUR.rows }, (_, i) => i + 1);
    await prisma.control.createMany({ data: rows.map((i) => ({ tenantId: slug, name: `Control ${i}`, code: `L-${i}` })) });
    await prisma.risk.createMany({ data: rows.map((i) => ({ tenantId: slug, title: `Risk ${i}` })) });
    await prisma.task.createMany({ data: rows.map((i) => ({ tenantId: slug, title: `Task ${i}`, createdByUserId: user.id })) });
    return { tenantId: slug, userId: user.id };
}

/** The second process: one list after another until told to stop, then every time it measured. */
async function readAsNeighbour(tenantId: string, userId: string): Promise<void> {
    const { resolveMemberContext } = await import('@/app-layer/context-system');
    const { listControlsPaginated } = await import('@/app-layer/usecases/control');
    const { listRisksPaginated } = await import('@/app-layer/usecases/risk');
    const { listTasksPaginated } = await import('@/app-layer/usecases/task');
    const ctx = await resolveMemberContext({ tenantId, userId, job: 'erp-month-end-load' });
    if (!ctx) throw new Error('The neighbour may not read.');
    const lists = [listControlsPaginated, listRisksPaginated, listTasksPaginated];
    const reads: Read[] = [];
    let stopped = false;
    process.on('message', () => { stopped = true; });
    for (let i = 0; !stopped; i += 1) {
        const at = Date.now();
        const began = performance.now();
        await lists[i % lists.length](ctx, { limit: NEIGHBOUR.page });
        // The first reads open the pool and compile the queries.
        if (i >= lists.length * 5) reads.push({ at, ms: performance.now() - began });
        if (i === lists.length * 5) process.send?.('ready');
        await new Promise((done) => setTimeout(done, NEIGHBOUR.pauseMs));
    }
    process.send?.(reads);
}

const answerOf = <T>(child: ChildProcess) => new Promise<T>((resolve, reject) => {
    child.once('message', (m) => resolve(m as T));
    child.once('exit', () => reject(new Error('The neighbour stopped.')));
});

/** Every row of these workspaces, in every table that names a workspace, then the workspaces and their people. */
async function removeWorkspaces(prisma: PrismaClient, tenants: readonly string[]): Promise<void> {
    const tables = await prisma.$queryRaw<Array<{ name: string }>>`
        SELECT c.table_name AS name FROM information_schema.columns c JOIN information_schema.tables t USING (table_schema, table_name)
        WHERE c.table_schema = 'public' AND c.column_name = 'tenantId' AND t.table_type = 'BASE TABLE'`;
    const members = await prisma.tenantMembership.findMany({ where: { tenantId: { in: [...tenants] } }, select: { userId: true }, take: 1_000 });
    const homes = await prisma.tenant.findMany({ where: { id: { in: [...tenants] } }, select: { organizationId: true }, take: 100 });
    const orgs = homes.flatMap((h) => (h.organizationId ? [h.organizationId] : []));
    await prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe('SET LOCAL session_replication_role = replica');
        for (const { name } of tables) await tx.$executeRawUnsafe(`DELETE FROM "${name}" WHERE "tenantId" = ANY($1::text[])`, tenants);
        await tx.$executeRawUnsafe('DELETE FROM "Tenant" WHERE "id" = ANY($1::text[])', tenants);
        await tx.$executeRawUnsafe('DELETE FROM "User" WHERE "id" = ANY($1::text[])', members.map((m) => m.userId));
        for (const table of ['OrganizationModuleGrant', 'OrgAuditLog']) await tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE "organizationId" = ANY($1::text[])`, orgs);
        await tx.$executeRawUnsafe('DELETE FROM "Organization" WHERE "id" = ANY($1::text[])', orgs);
    }, { timeout: 300_000 });
}

export async function main(argv: readonly string[]): Promise<number> {
    for (const address of [process.env.DATABASE_URL, process.env.DIRECT_DATABASE_URL, process.env.DATABASE_READ_URL].filter((a, i) => i === 0 || a)) {
        const refusal = localDatabaseRefusal(address);
        if (refusal) {
            process.stderr.write(`${refusal}\n`);
            return 2;
        }
    }
    const files = mkdtempSync(join(tmpdir(), 'erp-month-end-'));
    // No cache and no queue: a list a cache answers would say nothing of the database.
    delete process.env.REDIS_URL;
    Object.assign(process.env, {
        SKIP_ENV_VALIDATION: '1', STORAGE_PROVIDER: 'local', FILE_STORAGE_ROOT: files, UPLOAD_DIR: files, LOG_LEVEL: 'error', DATABASE_URL_TEST: process.env.DATABASE_URL,
    });
    if (argv[0] === '--neighbour') {
        await readAsNeighbour(argv[1], argv[2]);
        return 0;
    }
    const sizes = sizesOf(argv);
    const { prismaTestClient } = await import('../tests/helpers/db');
    const { saftWorld } = await import('../tests/helpers/erp-saft-world');
    const { costingWorld } = await import('../tests/helpers/erp-costing-fixture');
    const { openPayrollShop } = await import('../tests/helpers/erp-payroll-fixtures');
    const { startErpCloseRun, getErpCloseRun, refreshErpCloseRun } = await import('@/app-layer/usecases/erp/close/runs');
    const { freezeErpCloseRun, lockErpCloseRun } = await import('@/app-layer/usecases/erp/close/lock');
    const { getErpSaftReadiness } = await import('@/app-layer/usecases/erp/saft/readiness');
    const { postErpPayRun } = await import('@/app-layer/usecases/erp/hr/payroll/run-posting');
    const { env } = await import('@/env');
    // The workspaces are named after this module was read, so the flag is read live here.
    Object.defineProperty(env, 'MODULE_PREVIEW_ERP_TENANTS', { get: () => process.env.MODULE_PREVIEW_ERP_TENANTS });
    const prisma: PrismaClient = prismaTestClient();
    const tenants: string[] = [];
    let child: ChildProcess | null = null;
    const steps: Array<{ step: string; from: number; to: number; peakMemoryMb: number }> = [];
    async function timed<T>(step: string, act: () => Promise<T>): Promise<T> {
        resetPeakMemory();
        const from = Date.now();
        const answer = await act();
        steps.push({ step, from, to: Date.now(), peakMemoryMb: peakMemoryMb() });
        return answer;
    }
    try {
        const seeding = Date.now();
        const s = saftWorld(prisma, 'erpload');
        await s.w.setUp();
        tenants.push(...s.w.tenants);
        const book = await seedSales(prisma, s, sizes);
        const c = await costingWorld(prisma, s.w);
        await seedStock(prisma, c, sizes.movements);
        const shop = await openPayrollShop(prisma, 'load');
        tenants.push(shop.ws.tenantId);
        const people = [];
        for (let i = 1; i <= sizes.payslips; i += 1) people.push(await shop.person(`Load Person ${i}`));
        await shop.work(people, PAY_MONTH);
        const neighbour = await seedNeighbour(prisma);
        tenants.push(neighbour.tenantId);
        // The planner would learn the new rows by itself in time; here it is told.
        await prisma.$executeRawUnsafe('ANALYZE');
        const seededMs = Date.now() - seeding;

        child = fork(__filename, ['--neighbour', neighbour.tenantId, neighbour.userId], { execArgv: process.execArgv, env: process.env });
        await answerOf<string>(child);
        const quietFrom = Date.now();
        await new Promise((done) => setTimeout(done, NEIGHBOUR.quietMs));
        const quietTo = Date.now();

        const costing = await timed('stock costing', async () => {
            let run = await c.run();
            const all = { movementLines: run.movementLines, entries: run.entries, batchesPosted: run.batchesPosted, runs: 1, waiting: run.waiting };
            while (!run.done && all.runs < 50) {
                run = await c.run();
                all.movementLines += run.movementLines;
                all.entries += run.entries;
                all.batchesPosted += run.batchesPosted;
                all.runs += 1;
                all.waiting = run.waiting;
            }
            return { ...all, done: run.done };
        });
        const draft = await timed('VAT return prepared', () => s.t.generate(book, 'VAT_RETURN', MONTH));
        await timed('VAT return approved', () => s.t.approve(draft));
        const close = await s.close.companyOf(book.bookId);
        const started = await timed('close started, every source read', () => startErpCloseRun(close.owner, { bookId: book.bookId, periodCode: MONTH, commandId: randomUUID() }));
        await timed('close sources read again', () => refreshErpCloseRun(close.owner, book.bookId, started.id));
        await timed('close signed', () => close.signAll(started.id));
        await timed('close frozen and locked', async () => {
            const { version } = await getErpCloseRun(close.owner, book.bookId, started.id);
            const frozen = await freezeErpCloseRun(close.owner, book.bookId, started.id, { expectedVersion: version });
            await lockErpCloseRun(close.controller, book.bookId, started.id, { expectedVersion: frozen.version });
        });
        const clerk = await s.t.as('clerk');
        await timed('SAF-T readiness', () => getErpSaftReadiness(clerk, { bookId: book.bookId, periodLabel: MONTH }));
        const packet = await timed('SAF-T file built', () => s.f.draft(book.bookId, 'SAF_T', MONTH));
        const blockers = packet.findings.filter((f) => f.severity === 'BLOCKER').map((f) => f.code);
        if (blockers.length > 0) throw new Error(`The SAF-T file was not written: ${JSON.stringify([packet.findings, (packet.content as { ties?: unknown }).ties])}`);
        const written = await timed('SAF-T file read back', () => s.fileOf(packet.id));
        await timed('working time approved', () => shop.approveMonth(PAY_MONTH));
        const prepared = await timed('payslips prepared', () => shop.prepare(PAY_MONTH));
        const decided = await timed('pay run approved', () => shop.decide(prepared, { acknowledgeIsolated: true }));
        await timed('pay run posted', () => postErpPayRun(shop.preparer, decided.id));

        const answer = answerOf<Read[]>(child);
        child.send('stop');
        const reads = await answer;
        child = null;
        const where = { where: { bookId: book.bookId } };
        const [invoices, journals, lines, movements, payslips, database] = [
            await prisma.erpSalesDocument.count(where), await prisma.erpJournal.count(where), await prisma.erpJournalLine.count(where),
            await prisma.erpStockMovement.count({ where: { tenantId: s.w.T1 } }), await prisma.erpPayslip.count({ where: { tenantId: shop.ws.tenantId } }),
            await prisma.$queryRaw<Array<{ version: string }>>`SELECT split_part(version(), ' ', 2) AS version`,
        ];
        process.stdout.write(`${JSON.stringify({
            note: 'Synthetic rows on one machine. These are this machine\'s figures, not production\'s.',
            machine: { cpus: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30), node: process.version, postgres: database[0]?.version },
            asked: sizes, held: { invoices, journals, journalLines: lines, stockMovements: movements, payslips }, seededMs,
            results: { costing, saft: { packetStatus: packet.packetStatus, bytes: written.length } },
            steps: steps.map((x) => ({ step: x.step, ms: x.to - x.from, peakMemoryMb: x.peakMemoryMb, neighbour: readTimes(reads, x.from, x.to) })),
            monthEndMs: steps[steps.length - 1].to - steps[0].from,
            neighbour: { before: readTimes(reads, quietFrom, quietTo), during: readTimes(reads, steps[0].from, steps[steps.length - 1].to) },
        }, null, 2)}\n`);
        return costing.done ? 0 : 3;
    } finally {
        child?.kill();
        if (tenants.length > 0 && !argv.includes('--keep')) await removeWorkspaces(prisma, tenants);
        await prisma.$disconnect();
        rmSync(files, { recursive: true, force: true });
    }
}

if (require.main === module) {
    void main(process.argv.slice(2)).then(
        (code) => process.exit(code),
        (err: unknown) => {
            process.stderr.write(`${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`);
            process.exit(1);
        },
    );
}
