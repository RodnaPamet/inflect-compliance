/**
 * ERP's restore checks and the release of its hold (Inflect Business P27, rule
 * 13). Run by the workspace's owner in person, who also approves for the books.
 *
 * Six checks, always all six, against the manifest and the rows here:
 *
 *   - DOCUMENTS: every number up to the highest ever given has its document
 *     here or a settled line, no number has two, and every document recorded
 *     again is posted.
 *   - PAYMENTS, FILINGS, PAYROLL: nothing the restore lost is open, and nothing
 *     caught on its way is still unknown.
 *   - STOCK: every warehouse's balances are what its movements add up to.
 *   - OBJECTS: the newest stored files are read back and hashed. How many were
 *     stored and how many were read are both reported.
 *
 * None of them can see a cash voucher or a stock movement that was lost, so the
 * release also asks where the owner's comparison of both with the papers is
 * kept, and stores it with the checks.
 *
 * The release runs them again. If one does not pass, what they found is
 * recorded, and the refusal follows after that commit (409
 * `ERP_RESTORE_CHECKS_FAILED`). The audit rows hold kinds, counts and ids only.
 */
import { createHash } from 'crypto';
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import {
    recordModuleDispatchChecksInTx,
    releaseModuleDispatchHoldInTx,
    republishModuleEvents,
} from '@/app-layer/automation/module-dispatch-hold';
import { findObjectByKey } from '@/lib/storage';
import { badRequest, ConflictError } from '@/lib/errors/types';
import {
    ERP_RESTORE_CHECK_IDS_MAX,
    restoreCheck,
    restoreChecksPass,
    unexplainedNumbers,
    type ErpLostEffectKind,
    type ErpRestoreCheck,
    type ErpRestoreCheckCode,
    type ErpRestoreChecksRecord,
    type ErpRestoreSignOff,
} from '@/lib/erp/restore-hold';
import { readableChecks } from './cutover/effect-access';
import { lockLostEffectsInTx } from './cutover/lost-effects';
import { erpStaleVersion } from './policy';
import { assertErpRestoreReleaser, erpManifestOf, erpRestoreHoldView, openErpHoldInTx, type ErpHoldRow, type ErpRestoreHoldView } from './restore-hold';
import { ERP_SALES_SOURCE_SYSTEM } from './sales-documents';
import { reconcileWarehouseInTx } from './stock-reads';
import { asJson, cleanTaxRef } from './tax-support';

/** Documents issued after the restore point, and lost lines, that one check reads. */
export const ERP_RESTORE_DOCUMENTS_MAX = 10_000;
export const ERP_RESTORE_WAREHOUSES_MAX = 200;
/** Stored files of each kind one check reads back, the newest first. */
export const ERP_RESTORE_OBJECTS_MAX = 500;

const IDS = ERP_RESTORE_CHECK_IDS_MAX;

// ─── DOCUMENTS ────────────────────────────────────────────────────────────

async function checkDocuments(ctx: RequestContext, hold: ErpHoldRow): Promise<ErpRestoreCheck> {
    const { tenantId } = ctx;
    const take = ERP_RESTORE_DOCUMENTS_MAX + 1;
    const found = await runInTenantContext(ctx, async (db) => {
        const books = await db.erpBook.findMany({ where: { tenantId }, select: { id: true }, orderBy: { id: 'asc' }, take });
        const kept = await db.erpSalesDocument.groupBy({
            by: ['bookId'], where: { tenantId, number: { not: null }, issuedAt: { lte: hold.restoredFromAt } }, _max: { number: true },
        });
        const carried = await db.erpSalesDocument.findMany({
            where: { tenantId, number: { not: null }, issuedAt: { gt: hold.restoredFromAt } },
            select: { id: true, bookId: true, number: true, status: true, journalId: true }, orderBy: { id: 'asc' }, take,
        });
        // Every hold's lines: a number an earlier restore settled outside stays explained.
        const effects = await db.erpLostEffect.findMany({
            where: { tenantId, effectKind: 'SALES_DOCUMENT' },
            select: { id: true, bookId: true, documentNumber: true, effectState: true, settledCode: true, settledTargetId: true }, orderBy: { id: 'asc' }, take,
        });
        const floors = await db.erpNumberFloor.groupBy({ by: ['bookId'], where: { tenantId, floorCause: 'RESTORE' }, _max: { floorNumber: true } });
        // Up to a cutover's floor the numbers are the former system's. One the backup kept bounds what was given after it.
        const former = await db.erpNumberFloor.groupBy({
            by: ['bookId'], where: { tenantId, floorCause: 'CUTOVER', createdAt: { lte: hold.restoredFromAt } }, _max: { floorNumber: true },
        });
        const again = effects.flatMap((e) => (e.settledCode === 'RECORDED_AGAIN' && e.settledTargetId ? [e.settledTargetId] : []));
        const unposted = again.length === 0 ? [] : await db.erpSalesDocument.findMany({
            where: { tenantId, id: { in: again }, status: 'ISSUED', journalId: null }, select: { id: true }, orderBy: { id: 'asc' }, take: IDS,
        });
        return { books, kept, carried, effects, floors, former, unposted, broken: await brokenPostings(db, tenantId) };
    });

    const { books, kept, carried, effects, floors, former, unposted, broken } = found;
    const manifest = new Map(erpManifestOf(hold).books.map((b) => [b.bookId, b.highestNumber]));
    const open = effects.filter((e) => e.effectState === 'OPEN');
    const numbers = (list: readonly { bookId: string; documentNumber: number | null }[], bookId: string) => list.flatMap((e) => (e.bookId === bookId && e.documentNumber !== null ? [e.documentNumber] : []));
    let unexplained = 0;
    const unexplainedBooks: string[] = [];
    const twice: string[] = [];
    let twicePosted = 0;
    for (const { id } of books) {
        const here = carried.filter((d) => d.bookId === id);
        const mine = here.map((d) => d.number as number);
        const settled = numbers(effects.filter((e) => e.effectState === 'SETTLED'), id);
        const missing = unexplainedNumbers({
            lastKept: Math.max(kept.find((k) => k.bookId === id)?._max.number ?? 0, former.find((f) => f.bookId === id)?._max.floorNumber ?? 0) || null,
            highest: Math.max(manifest.get(id) ?? 0, floors.find((f) => f.bookId === id)?._max.floorNumber ?? 0, mine.reduce((a, n) => Math.max(a, n), 0)),
            carried: mine, settled, open: numbers(open, id),
        });
        if (missing.count > 0) unexplainedBooks.push(id);
        unexplained += missing.count;
        // One that is posted can only be corrected by a note, once released.
        const outside = new Set(numbers(effects.filter((e) => e.settledCode === 'SETTLED_OUTSIDE'), id));
        const repeats = here.filter((d) => outside.has(d.number as number) && d.status === 'ISSUED');
        twice.push(...repeats.filter((d) => d.journalId === null).map((d) => d.id));
        twicePosted += repeats.filter((d) => d.journalId !== null).length;
    }

    const codes: ErpRestoreCheckCode[] = [];
    if (open.length > 0) codes.push('LOST_EFFECT_OPEN');
    if (unexplained > 0) codes.push('NUMBER_UNEXPLAINED');
    if (twice.length > 0) codes.push('NUMBER_GIVEN_TWICE');
    if (unposted.length > 0 || broken.length > 0) codes.push('JOURNAL_MISSING');
    if ([books, carried, effects].some((l) => l.length === take)) codes.push('DOCUMENTS_TRUNCATED');
    return restoreCheck('DOCUMENTS', codes, {
        books: books.length, givenAfterRestorePoint: carried.length, lost: effects.length,
        lostOpen: open.length, numbersUnexplained: unexplained, numbersTwice: twice.length, numbersTwicePosted: twicePosted, unposted: unposted.length, brokenPostings: broken.length,
    }, [...open.map((e) => e.id), ...unexplainedBooks, ...twice, ...unposted.map((d) => d.id), ...broken]);
}

/** Documents whose journal is gone, and sales journals whose document is. */
async function brokenPostings(db: PrismaTx, tenantId: string): Promise<string[]> {
    const rows = await db.$queryRawUnsafe<{ id: string }[]>(
        `(SELECT d."id" FROM "ErpSalesDocument" d LEFT JOIN "ErpJournal" j ON j."id" = d."journalId" AND j."tenantId" = d."tenantId"
           WHERE d."tenantId" = $1 AND d."journalId" IS NOT NULL AND (j."id" IS NULL OR j."status" = 'DISCARDED') ORDER BY 1 LIMIT ${IDS})
         UNION ALL
         (SELECT e."journalId" FROM "ErpSourceEvent" e JOIN "ErpJournal" j ON j."id" = e."journalId"
           WHERE e."tenantId" = $1 AND e."sourceSystem" = $2 AND j."status" <> 'DISCARDED'
             AND NOT EXISTS (SELECT 1 FROM "ErpSalesDocument" d WHERE d."id" = e."sourceId" AND d."tenantId" = e."tenantId") ORDER BY 1 LIMIT ${IDS})`,
        tenantId, ERP_SALES_SOURCE_SYSTEM,
    );
    return rows.map((r) => r.id);
}

// ─── PAYMENTS, FILINGS, PAYROLL ───────────────────────────────────────────

/** The open lines of some kinds: how many, and the first of them. */
async function openLines(db: PrismaTx, tenantId: string, kinds: readonly ErpLostEffectKind[]) {
    const where = { tenantId, effectKind: { in: [...kinds] }, effectState: 'OPEN' };
    const count = await db.erpLostEffect.count({ where });
    const rows = count === 0 ? [] : await db.erpLostEffect.findMany({ where, select: { id: true }, orderBy: { id: 'asc' }, take: IDS });
    return { count, ids: rows.map((r) => r.id) };
}

const page = { select: { id: true }, orderBy: { id: 'asc' }, take: IDS } as const;
const idsOf = (rows: readonly { id: string }[]) => rows.map((r) => r.id);

async function checkPayments(ctx: RequestContext): Promise<ErpRestoreCheck> {
    const { tenantId } = ctx;
    return runInTenantContext(ctx, async (db) => {
        const lost = await openLines(db, tenantId, ['PAYMENT_BATCH']);
        const unknown = { tenantId, lineState: { in: ['DISPATCHED', 'UNKNOWN'] } };
        const lines = await db.erpPaymentInstruction.count({ where: unknown });
        const sending = await db.erpPaymentDispatch.count({ where: { tenantId, dispatchState: 'SENDING' } });
        const named = lines === 0 ? [] : await db.erpPaymentInstruction.findMany({ where: unknown, ...page });
        return restoreCheck('PAYMENTS', [...(lost.count > 0 ? ['LOST_EFFECT_OPEN' as const] : []), ...(lines + sending > 0 ? ['PAYMENT_UNRESOLVED' as const] : [])],
            { lostOpen: lost.count, unresolved: lines, sending }, [...lost.ids, ...idsOf(named)]);
    });
}

async function checkFilings(ctx: RequestContext): Promise<ErpRestoreCheck> {
    const { tenantId } = ctx;
    return runInTenantContext(ctx, async (db) => {
        const lost = await openLines(db, tenantId, ['FILING']);
        const where = { tenantId, attemptStatus: { in: ['DISPATCHING', 'UNKNOWN'] } };
        const unresolved = await db.erpFilingAttempt.count({ where });
        const named = unresolved === 0 ? [] : await db.erpFilingAttempt.findMany({ where, ...page });
        return restoreCheck('FILINGS', [...(lost.count > 0 ? ['LOST_EFFECT_OPEN' as const] : []), ...(unresolved > 0 ? ['FILING_UNRESOLVED' as const] : [])],
            { lostOpen: lost.count, unresolved }, [...lost.ids, ...idsOf(named)]);
    });
}

async function checkPayroll(ctx: RequestContext): Promise<ErpRestoreCheck> {
    const { tenantId } = ctx;
    return runInTenantContext(ctx, async (db) => {
        const lost = await openLines(db, tenantId, ['DECLARATION', 'REGISTER_RECORD']);
        const declaring = { tenantId, attemptStatus: { in: ['DISPATCHING', 'UNKNOWN'] } };
        const registering: Prisma.ErpEmploymentSubmissionWhereInput = { tenantId, OR: [{ status: { in: ['DISPATCHING', 'UNKNOWN'] } }, { status: 'READY', handedOffAt: { not: null } }] };
        const declarations = await db.erpDeclarationAttempt.count({ where: declaring });
        const records = await db.erpEmploymentSubmission.count({ where: registering });
        const named = [
            ...(declarations === 0 ? [] : await db.erpDeclarationAttempt.findMany({ where: declaring, ...page })),
            ...(records === 0 ? [] : await db.erpEmploymentSubmission.findMany({ where: registering, ...page })),
        ];
        return restoreCheck('PAYROLL', [
            ...(lost.count > 0 ? ['LOST_EFFECT_OPEN' as const] : []), ...(declarations > 0 ? ['DECLARATION_UNRESOLVED' as const] : []),
            ...(records > 0 ? ['REGISTER_RECORD_UNRESOLVED' as const] : []),
        ], { lostOpen: lost.count, declarationsUnresolved: declarations, registerRecordsUnresolved: records }, [...lost.ids, ...idsOf(named)]);
    });
}

// ─── STOCK ────────────────────────────────────────────────────────────────

async function checkStock(ctx: RequestContext): Promise<ErpRestoreCheck> {
    const rows = await runInTenantContext(ctx, (db) => db.erpWarehouse.findMany({
        where: { tenantId: ctx.tenantId }, select: { id: true }, orderBy: { id: 'asc' }, take: ERP_RESTORE_WAREHOUSES_MAX + 1,
    }));
    const checked = rows.slice(0, ERP_RESTORE_WAREHOUSES_MAX);
    const different: string[] = [];
    let places = 0;
    for (const { id } of checked) {
        // Each warehouse is one statement of its own, 200 at most.
        const r = await runInTenantContext(ctx, (db) => reconcileWarehouseInTx(db, ctx, id));
        places += r.places;
        if (r.state === 'DIFFERENT') different.push(id);
    }
    return restoreCheck('STOCK', [...(different.length > 0 ? ['STOCK_DIFFERS' as const] : []), ...(rows.length > checked.length ? ['STOCK_TRUNCATED' as const] : [])],
        { warehouses: checked.length, places, different: different.length }, different);
}

// ─── OBJECTS ──────────────────────────────────────────────────────────────

interface StoredFile { readonly id: string; readonly sha256: string; readonly bytes: number; readonly key: string | null }

/** The bytes as they are kept today, from whichever store holds them. */
async function fileState(tenantId: string, f: StoredFile): Promise<'OK' | 'MISSING' | 'ALTERED'> {
    if (f.key === null) return 'ALTERED';
    const hash = createHash('sha256');
    let bytes = 0;
    try {
        const found = await findObjectByKey(f.key, { tenantId });
        if (!found) return 'MISSING';
        for await (const chunk of found.open()) {
            const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
            bytes += part.length;
            if (bytes > f.bytes) return 'ALTERED';
            hash.update(part);
        }
    } catch {
        return 'MISSING';
    }
    return bytes === f.bytes && hash.digest('hex') === f.sha256 ? 'OK' : 'ALTERED';
}

async function checkObjects(ctx: RequestContext): Promise<ErpRestoreCheck> {
    const where = { tenantId: ctx.tenantId };
    const newest = { orderBy: [{ createdAt: 'desc' as const }, { id: 'asc' as const }], take: ERP_RESTORE_OBJECTS_MAX };
    const { stored, files } = await runInTenantContext(ctx, async (db) => {
        const bills = await db.erpSupplierBill.findMany({ where, select: { id: true, fileRecordId: true, fileSha256: true, sizeBytes: true }, ...newest });
        const records = bills.length === 0 ? [] : await db.fileRecord.findMany({
            where: { ...where, id: { in: bills.map((b) => b.fileRecordId) } }, select: { id: true, pathKey: true, sha256: true }, take: bills.length,
        });
        const byId = new Map(records.map((r) => [r.id, r]));
        const exported = await db.erpStockExportFile.findMany({ where, select: { id: true, contentSha256: true, byteLength: true, fileStorageKey: true }, ...newest });
        const list: StoredFile[] = [
            ...bills.map((b) => {
                const r = byId.get(b.fileRecordId);
                return { id: b.id, sha256: b.fileSha256, bytes: b.sizeBytes, key: r && r.sha256 === b.fileSha256 ? r.pathKey : null };
            }),
            ...exported.map((f) => ({ id: f.id, sha256: f.contentSha256, bytes: f.byteLength, key: f.fileStorageKey })),
        ];
        return { stored: await db.erpSupplierBill.count({ where }) + await db.erpStockExportFile.count({ where }), files: list };
    });
    const missing: string[] = [];
    const altered: string[] = [];
    for (const f of files) {
        const state = await fileState(ctx.tenantId, f);
        if (state === 'MISSING') missing.push(f.id);
        if (state === 'ALTERED') altered.push(f.id);
    }
    const digest = createHash('sha256').update(files.map((f) => `${f.id}:${f.sha256}\n`).sort().join(''), 'utf8').digest('hex');
    return restoreCheck('OBJECTS', [...(missing.length > 0 ? ['OBJECT_MISSING' as const] : []), ...(altered.length > 0 ? ['OBJECT_ALTERED' as const] : [])],
        { stored, checked: files.length, missing: missing.length, altered: altered.length }, [...missing, ...altered], digest);
}

// ─── Running them, and the release ────────────────────────────────────────

async function runChecks(ctx: RequestContext, hold: ErpHoldRow): Promise<ErpRestoreCheck[]> {
    return [await checkDocuments(ctx, hold), await checkPayments(ctx), await checkFilings(ctx), await checkPayroll(ctx), await checkStock(ctx), await checkObjects(ctx)];
}

const stale = (version: number) => erpStaleVersion('restore hold', { version });

async function recordChecks(ctx: RequestContext, hold: ErpHoldRow, checks: readonly ErpRestoreCheck[]): Promise<ErpHoldRow> {
    return runInTenantContext(ctx, async (db) => {
        const recorded = await recordModuleDispatchChecksInTx(db, hold, asJson(checks), new Date());
        if (!recorded) throw stale((await openErpHoldInTx(db, ctx.tenantId)).version);
        await logEvent(db, ctx, {
            action: 'ERP_RESTORE_CHECKS_RUN', entityType: 'ModuleDispatchHold', entityId: hold.id,
            detailsJson: { category: 'custom', event: 'erp_restore_checks_run', passed: restoreChecksPass(checks), failed: checks.filter((c) => !c.passed).map((c) => c.kind) },
        });
        return recorded;
    });
}

/** Run the six checks and record what they found. Releases nothing. */
export async function runErpRestoreChecks(ctx: RequestContext): Promise<ErpRestoreHoldView> {
    await assertErpRestoreReleaser(ctx);
    const hold = await runInTenantContext(ctx, (db) => openErpHoldInTx(db, ctx.tenantId));
    return erpRestoreHoldView(ctx, await recordChecks(ctx, hold, await runChecks(ctx, hold)));
}

export interface ErpRestoreReleaseResult extends ErpRestoreHoldView {
    readonly republished: number;
    readonly republishFailed: number;
    readonly republishTruncated: boolean;
}

export interface ReleaseErpRestoreHoldInput {
    readonly expectedVersion: number;
    /** Where the comparison of the cash vouchers with the paper ones since the restore point is kept. */
    readonly cashSignOff?: string;
    /** The same for the warehouses' deliveries, receipts and counts. */
    readonly stockSignOff?: string;
}

function signOffOf(input: ReleaseErpRestoreHoldInput): ErpRestoreSignOff {
    const missing = [...(input.cashSignOff?.trim() ? [] : ['CASH']), ...(input.stockSignOff?.trim() ? [] : ['STOCK'])];
    if (missing.length > 0) {
        throw badRequest('Compare the cash vouchers and the stock papers since the restore with ERP first, and name where each comparison is kept. No check can see what was lost of these.', {
            reason: 'ERP_RESTORE_SIGN_OFF_NEEDED', missing,
        });
    }
    return { cash: cleanTaxRef(input.cashSignOff, 'cashSignOff'), stock: cleanTaxRef(input.stockSignOff, 'stockSignOff') };
}

/**
 * Release the hold, naming the version read. The checks run again here, and
 * only six passes and a sign-off for cash and stock release it.
 */
export async function releaseErpRestoreHold(
    ctx: RequestContext, input: ReleaseErpRestoreHoldInput, deps: { republish: typeof republishModuleEvents } = { republish: republishModuleEvents },
): Promise<ErpRestoreReleaseResult> {
    await assertErpRestoreReleaser(ctx);
    const seen = await runInTenantContext(ctx, (db) => openErpHoldInTx(db, ctx.tenantId));
    if (seen.version !== input.expectedVersion) throw stale(seen.version);
    const signOff = signOffOf(input);
    const checks = await runChecks(ctx, seen);
    if (!restoreChecksPass(checks)) {
        const recorded = await recordChecks(ctx, seen, checks);
        throw new ConflictError('ERP cannot be released yet: a restore check did not pass.', { reason: 'ERP_RESTORE_CHECKS_FAILED', version: recorded.version, ...readableChecks(ctx, checks) });
    }
    const released = await runInTenantContext(ctx, async (db) => {
        // A line added while the checks ran keeps the hold.
        await lockLostEffectsInTx(db, ctx.tenantId);
        if (await db.erpLostEffect.count({ where: { tenantId: ctx.tenantId, effectState: 'OPEN' } }) > 0) throw stale((await openErpHoldInTx(db, ctx.tenantId)).version);
        const out = await releaseModuleDispatchHoldInTx(db, { hold: seen, releasedByUserId: ctx.userId as string, checks: asJson({ checks, signOff } satisfies ErpRestoreChecksRecord), now: new Date() });
        if (!out) throw stale((await openErpHoldInTx(db, ctx.tenantId)).version);
        await logEvent(db, ctx, {
            action: 'ERP_RESTORE_HOLD_RELEASED', entityType: 'ModuleDispatchHold', entityId: seen.id,
            detailsJson: { category: 'custom', event: 'erp_restore_hold_released', republishedEvents: out.republish.length, republishTruncated: out.republishTruncated, signedOff: ['CASH', 'STOCK'] },
        });
        return out;
    });
    const queued = await deps.republish(released.republish);
    return { ...erpRestoreHoldView(ctx, released.hold), republished: queued.queued, republishFailed: queued.failed, republishTruncated: released.republishTruncated };
}
