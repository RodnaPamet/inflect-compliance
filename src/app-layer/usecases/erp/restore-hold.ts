/**
 * ERP's restore hold (Inflect Business P27, rule 13): placing it after a
 * database restore, and reading it.
 *
 * Placing it is an operator's act (`scripts/erp-restore-hold.ts`), done once the
 * restored database is up and before any worker or web process starts on it. In
 * one transaction of the owning client it:
 *
 *   - places the Platform `ModuleDispatchHold` for ERP, with the manifest
 *     (`src/lib/erp/restore-hold.ts`). From then on nothing is issued, sent or
 *     filed, and every ERP job pauses;
 *   - moves every payment, filing, declaration and register record caught on
 *     its way to UNKNOWN with `RESTORE_UNCERTAIN`. The lost timeline may hold
 *     the answer, and an unknown one is never sent again: a person records what
 *     the bank or the portal shows;
 *   - writes one `ErpLostEffect` for everything the manifest names that this
 *     database does not show as having left;
 *   - gives each book a number floor, so no later document takes a number that
 *     was already given.
 *
 * The global client is used because the workspace is this usecase's input and
 * `app_user` cannot insert a hold. The release is a person's
 * (`restore-checks.ts`).
 */
import type { Prisma } from '@prisma/client';
import prisma from '@/lib/prisma';
import type { RequestContext } from '@/app-layer/types';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { buildTenantSystemJobContext } from '@/app-layer/context-system';
import { placeModuleDispatchHoldInTx, readOpenModuleDispatchHold } from '@/app-layer/automation/module-dispatch-hold';
import { runWithAuditContext } from '@/lib/audit-context';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dayAsDate } from '@/lib/erp/books';
import {
    ERP_LOST_EFFECT_KINDS,
    ERP_RESTORE_MANIFEST_MAX,
    lostEffectReference,
    manifestCounts,
    parseErpRestoreManifest,
    readRestoreChecks,
    restoreChecksPass,
    type ErpLostEffectKind,
    type ErpRestoreCheck,
    type ErpRestoreManifest,
    type ErpRestoreManifestEffect,
    type ErpRestoreSignOff,
} from '@/lib/erp/restore-hold';
import { readableChecks, readableLostKinds } from './cutover/effect-access';
import { attemptCommand, attemptSelect, writeAttemptStep } from './filing/attempt-support';
import { attemptCommand as declarationCommand, attemptSelect as declarationSelect, writeStepInTx } from './hr/declarations/attempt-support';
import { assertErp, assertErpPerson, isErpPerson, holdsErpKey, recordErpDenial } from './policy';
import { asJson } from './tax-support';

export const ERP_RESTORE_HOLD_JOB = 'erp-restore-hold';
/** What a payment or a filing caught on its way at the restore is marked with. */
export const ERP_RESTORE_UNCERTAIN = 'RESTORE_UNCERTAIN';

/** Long enough for the largest manifest: nothing else runs on the database yet. */
const PLACEMENT_TIMEOUT_MS = 120_000;

export interface PlaceErpRestoreHoldInput {
    readonly tenantSlug: string;
    readonly restoredFromAt: Date;
    /** Parsed strictly before anything is written. */
    readonly manifest: unknown;
    readonly now?: Date;
}

export interface PlacedErpRestoreHold {
    readonly holdId: string;
    readonly tenantId: string;
    readonly manifest: Record<string, number>;
    readonly lostEffects: Record<ErpLostEffectKind, number>;
    readonly madeUncertain: UncertainCounts;
    readonly numberFloors: number;
    /** Books the manifest names that this database does not know: they were made after the restore point. */
    readonly booksUnknown: number;
}

export interface UncertainCounts {
    readonly payments: number;
    readonly filings: number;
    readonly declarations: number;
    readonly registerRecords: number;
}

/** Place ERP's restore hold in one workspace. Refused when it is already held (409). */
export async function placeErpRestoreHold(input: PlaceErpRestoreHoldInput): Promise<PlacedErpRestoreHold> {
    const manifest = parseErpRestoreManifest(input.manifest);
    const now = input.now ?? new Date();
    const tenant = await prisma.tenant.findUnique({ where: { slug: input.tenantSlug }, select: { id: true, slug: true, deletedAt: true } });
    if (!tenant || tenant.deletedAt) throw notFound('Workspace not found.', { reason: 'ERP_RESTORE_WORKSPACE_NOT_FOUND' });
    const ctx = await buildTenantSystemJobContext({ tenantId: tenant.id, tenantSlug: tenant.slug, job: ERP_RESTORE_HOLD_JOB });

    const placed = await runWithAuditContext(
        { tenantId: tenant.id, requestId: `job:${ERP_RESTORE_HOLD_JOB}`, source: ERP_RESTORE_HOLD_JOB },
        () => prisma.$transaction(async (tx) => {
            const hold = await placeModuleDispatchHoldInTx(tx, {
                tenantId: tenant.id, module: 'ERP', reason: 'RESTORE', restoredFromAt: input.restoredFromAt, manifest: asJson(manifest), now,
            });
            const booksUnknown = await checkBooksInTx(tx, tenant.id, manifest);
            const madeUncertain = await makeUncertainInTx(tx, ctx, hold.id, now);
            const lost = await findLostEffectsInTx(tx, tenant.id, manifest.effects, input.restoredFromAt);
            await tx.erpLostEffect.createMany({ data: lost.map((e) => lostEffectData(tenant.id, hold.id, e)) });
            const floors = await tx.erpNumberFloor.createMany({
                data: manifest.books.filter((b) => b.highestNumber > 0)
                    .map((b) => ({ tenantId: tenant.id, bookId: b.bookId, floorCause: 'RESTORE', causeId: hold.id, floorNumber: b.highestNumber })),
            });
            return { hold, booksUnknown, madeUncertain, lost, floors: floors.count };
        }, { timeout: PLACEMENT_TIMEOUT_MS, maxWait: 10_000 }),
    );

    const counts = manifestCounts(manifest);
    const lostEffects = Object.fromEntries(ERP_LOST_EFFECT_KINDS.map((k) => [k, placed.lost.filter((e) => e.kind === k).length])) as Record<ErpLostEffectKind, number>;
    await runInTenantContext(ctx, (db) => logEvent(db, ctx, {
        action: 'ERP_RESTORE_HOLD_PLACED', entityType: 'ModuleDispatchHold', entityId: placed.hold.id,
        detailsJson: {
            category: 'custom', event: 'erp_restore_hold_placed', restoredFromAt: input.restoredFromAt.toISOString(), manifest: counts,
            lostEffects, madeUncertain: placed.madeUncertain, numberFloors: placed.floors, booksUnknown: placed.booksUnknown,
        },
    }));
    return {
        holdId: placed.hold.id, tenantId: tenant.id, manifest: counts, lostEffects, madeUncertain: placed.madeUncertain, numberFloors: placed.floors, booksUnknown: placed.booksUnknown,
    };
}

export function lostEffectData(tenantId: string, holdId: string, e: ErpRestoreManifestEffect): Prisma.ErpLostEffectCreateManyInput {
    return {
        tenantId, holdId, bookId: e.bookId, effectKind: e.kind, effectReference: lostEffectReference(e), sourceReference: e.sourceReference,
        documentNumber: e.documentNumber ?? null, happenedOn: dayAsDate(e.day),
    };
}

/** Every book here must say its highest number, or its next document could repeat one. */
async function checkBooksInTx(tx: PrismaTx, tenantId: string, manifest: ErpRestoreManifest): Promise<number> {
    const listed = manifest.books.map((b) => b.bookId);
    const [unlisted, known] = await Promise.all([
        tx.erpBook.count({ where: { tenantId, id: { notIn: listed } } }),
        tx.erpBook.count({ where: { tenantId, id: { in: listed } } }),
    ]);
    if (unlisted > 0) {
        throw new ConflictError('The manifest leaves out a book of this workspace. List every book with the highest number it ever gave, or 0.', {
            reason: 'ERP_RESTORE_BOOK_UNLISTED', books: unlisted,
        });
    }
    return listed.length - known;
}

// ─── What was on its way ──────────────────────────────────────────────────

/**
 * Whatever was caught on its way becomes UNKNOWN. A payment that left and has
 * no answer here may have been answered in the lost timeline, so every one of
 * those waits for a person too.
 */
async function makeUncertainInTx(tx: PrismaTx, ctx: RequestContext, holdId: string, now: Date): Promise<UncertainCounts> {
    const tenantId = ctx.tenantId;
    await tx.erpPaymentDispatch.updateMany({ where: { tenantId, dispatchState: 'SENDING' }, data: { dispatchState: 'UNKNOWN', version: { increment: 1 } } });
    const sent = await tx.erpPaymentBatch.findMany({
        where: { tenantId, instructions: { some: { lineState: 'DISPATCHED' } } }, select: { id: true, releasedByUserId: true }, take: ERP_RESTORE_MANIFEST_MAX,
    });
    let payments = 0;
    for (const b of sent) {
        const moved = await tx.erpPaymentInstruction.updateMany({
            where: { tenantId, batchId: b.id, lineState: 'DISPATCHED' },
            data: { lineState: 'UNKNOWN', stateCode: ERP_RESTORE_UNCERTAIN, holdOwnerUserId: b.releasedByUserId, version: { increment: 1 } },
        });
        payments += moved.count;
    }

    const step = { kind: 'UNCERTAIN', occurredAt: now, acquisition: 'INFLECT', codes: [ERP_RESTORE_UNCERTAIN] } as const;
    const filings = await tx.erpFilingAttempt.findMany({ where: { tenantId, attemptStatus: 'DISPATCHING' }, select: attemptSelect, take: ERP_RESTORE_MANIFEST_MAX });
    for (const a of filings) await writeAttemptStep(tx, ctx, a, attemptCommand(ctx, `restore:${holdId}:${a.id}`, { attemptId: a.id, holdId }), step);
    const declarations = await tx.erpDeclarationAttempt.findMany({ where: { tenantId, attemptStatus: 'DISPATCHING' }, select: declarationSelect, take: ERP_RESTORE_MANIFEST_MAX });
    for (const a of declarations) await writeStepInTx(tx, ctx, a, declarationCommand(ctx, `restore:${holdId}:${a.id}`, { attemptId: a.id, holdId }), step);

    const records = await tx.erpEmploymentSubmission.updateMany({
        where: { tenantId, status: { in: ['READY', 'DISPATCHING'] }, handedOffAt: { not: null } }, data: { status: 'UNKNOWN', outcomeCode: ERP_RESTORE_UNCERTAIN, version: { increment: 1 } },
    });
    return { payments, filings: filings.length, declarations: declarations.length, registerRecords: records.count };
}

// ─── What this database does not know ─────────────────────────────────────

/**
 * The effects this database does not show as having left. A row put back to a
 * step before it left (an approved batch that was released since, a prepared
 * return that was filed) counts as lost, because acting on it would do it twice.
 */
export async function findLostEffectsInTx(
    db: PrismaTx, tenantId: string, effects: readonly ErpRestoreManifestEffect[], restoredFromAt: Date,
): Promise<readonly ErpRestoreManifestEffect[]> {
    const of = (kind: ErpLostEffectKind) => effects.filter((e) => e.kind === kind);
    const take = 2 * ERP_RESTORE_MANIFEST_MAX;
    const [documents, payments, filings, declarations, records] = [of('SALES_DOCUMENT'), of('PAYMENT_BATCH'), of('FILING'), of('DECLARATION'), of('REGISTER_RECORD')];
    const refs = (list: readonly ErpRestoreManifestEffect[]) => list.map((e) => e.reference);
    const sources = (list: readonly ErpRestoreManifestEffect[]) => list.map((e) => e.sourceReference);
    const none = Promise.resolve([] as never[]);

    const documentRows = await (documents.length === 0 ? none : db.erpSalesDocument.findMany({
        where: { tenantId, bookId: { in: [...new Set(documents.map((e) => e.bookId))] }, number: { in: documents.map((e) => e.documentNumber as number) } },
        select: { id: true, bookId: true, number: true, status: true, issuedAt: true }, take,
    }));
    const byNumber = new Map(documentRows.map((d) => [`${d.bookId} ${d.number}`, d]));
    const paid = await (payments.length === 0 ? none : db.erpPaymentInstruction.findMany({
        where: {
            tenantId, batchId: { in: refs(payments) }, batch: { batchStatus: 'RELEASED' }, OR: [{ openItemId: { in: sources(payments) } }, { obligationId: { in: sources(payments) } }],
        },
        select: { bookId: true, batchId: true, openItemId: true, obligationId: true }, take,
    }));
    const paidKeys = new Set(paid.map((l) => `${l.bookId} ${l.batchId} ${l.openItemId ?? l.obligationId}`));
    const attempts = await (filings.length === 0 ? none : db.erpFilingAttempt.findMany({
        where: { tenantId, id: { in: refs(filings) }, attemptStatus: { notIn: ['READY', 'NOT_SENT'] } }, select: { id: true, bookId: true }, take,
    }));
    const packages = await (filings.length === 0 ? none : db.erpTaxPackage.findMany({
        where: { tenantId, id: { in: refs(filings) }, packageStatus: { in: ['RECEIVED', 'ACCEPTED', 'REJECTED'] } }, select: { id: true, bookId: true }, take,
    }));
    const obligations = await (filings.length === 0 ? none : db.erpFilingObligation.findMany({
        where: { tenantId, id: { in: refs(filings) }, status: { in: ['HANDED_OFF', 'FILED'] } }, select: { id: true, bookId: true }, take,
    }));
    const filed = new Set([...attempts, ...packages, ...obligations].map((r) => `${r.bookId} ${r.id}`));
    const declared = new Set((await (declarations.length === 0 ? none : db.erpDeclarationAttempt.findMany({
        where: { tenantId, id: { in: refs(declarations) }, attemptStatus: { notIn: ['READY', 'NOT_SENT'] } }, select: { id: true, bookId: true }, take,
    }))).map((r) => `${r.bookId} ${r.id}`));
    const registered = new Set((await (records.length === 0 ? none : db.erpEmploymentSubmission.findMany({
        where: { tenantId, id: { in: refs(records) }, handedOffAt: { not: null }, status: { not: 'CANCELLED' } }, select: { id: true, employment: { select: { bookId: true } } }, take,
    }))).map((r) => `${r.employment.bookId} ${r.id}`));

    return effects.filter((e) => {
        const key = `${e.bookId} ${e.reference}`;
        switch (e.kind) {
            case 'SALES_DOCUMENT': {
                const d = byNumber.get(`${e.bookId} ${e.documentNumber}`);
                // The number may since have been given to something else here: only its own document, or one the backup kept, counts.
                const same = d !== undefined && (d.id === e.reference || (d.issuedAt !== null && d.issuedAt.getTime() <= restoredFromAt.getTime()));
                return !same || (e.voidCode !== undefined && d.status !== 'VOIDED');
            }
            case 'PAYMENT_BATCH': return !paidKeys.has(`${key} ${e.sourceReference}`);
            case 'FILING': return !filed.has(key);
            case 'DECLARATION': return !declared.has(key);
            case 'REGISTER_RECORD': return !registered.has(key);
        }
    });
}

// ─── Reading the hold ─────────────────────────────────────────────────────

export interface ErpRestoreHoldView {
    readonly held: boolean;
    readonly hold: {
        readonly id: string;
        readonly version: number;
        readonly heldAt: string;
        readonly restoredFromAt: string;
        /** Counted for the kinds the reader may see. */
        readonly manifest: Record<string, number>;
        /** Every book the operator's list names, one the restored copy lost too. */
        readonly manifestBooks: ErpRestoreManifest['books'];
        readonly lastCheckedAt: string | null;
        /** The checks the reader may see. */
        readonly lastChecks: readonly ErpRestoreCheck[] | null;
        /** Whether all six passed, those the reader may not see included. Null when never run. */
        readonly checksPassed: boolean | null;
        /** What the reader may not see: how many effects the manifest names, and how many checks found something. */
        readonly withheld: { readonly effects: number; readonly checksFailed: number };
        /** Where the owner's comparison of cash and stock is kept. Set by the release. */
        readonly signOff: ErpRestoreSignOff | null;
        readonly releasedAt: string | null;
    } | null;
    /** `settle`: settle what the restore lost. `release`: run the checks and release. */
    readonly can: { readonly settle: boolean; readonly release: boolean };
}

export type ErpHoldRow = Prisma.ModuleDispatchHoldGetPayload<object>;

/** The manifest of a stored hold. */
export function erpManifestOf(row: Pick<ErpHoldRow, 'manifestJson'>): ErpRestoreManifest {
    return parseErpRestoreManifest(row.manifestJson);
}

const maySettle = (ctx: RequestContext): boolean => isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
const mayRelease = (ctx: RequestContext): boolean => maySettle(ctx) && ctx.role === 'OWNER' && ctx.appPermissions?.admin?.tenant_lifecycle === true;

/** Refuse anybody but the workspace's owner in person, holding the approver's key. */
export async function assertErpRestoreReleaser(ctx: RequestContext): Promise<void> {
    await assertErpPerson(ctx, 'accounting_approve', 'ModuleDispatchHold', ctx.tenantId);
    if (mayRelease(ctx)) return;
    await recordErpDenial(ctx, 'ModuleDispatchHold', ctx.tenantId, 'ERP_RESTORE_OWNER_ONLY');
    throw forbidden('Only the workspace owner releases ERP after a restore.', { reason: 'ERP_RESTORE_OWNER_ONLY' });
}

export function erpRestoreHoldView(ctx: RequestContext, row: ErpHoldRow | null): ErpRestoreHoldView {
    const open = row !== null && row.releasedAt === null;
    const kinds = readableLostKinds(ctx);
    const manifest = row && erpManifestOf(row);
    const ran = readRestoreChecks(row?.lastChecksJson);
    const seen = ran && readableChecks(ctx, ran.checks);
    return {
        held: open,
        hold: row && manifest && {
            id: row.id, version: row.version, heldAt: row.heldAt.toISOString(), restoredFromAt: row.restoredFromAt.toISOString(), manifest: manifestCounts(manifest, kinds), manifestBooks: manifest.books,
            lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null, lastChecks: seen?.checks ?? null,
            checksPassed: ran && restoreChecksPass(ran.checks), withheld: { effects: manifest.effects.filter((e) => !kinds.includes(e.kind)).length, checksFailed: seen?.withheldFailed ?? 0 },
            signOff: ran?.signOff ?? null, releasedAt: row.releasedAt?.toISOString() ?? null,
        },
        can: { settle: open && maySettle(ctx), release: open && mayRelease(ctx) },
    };
}

/** The workspace's open ERP restore hold and what its last checks found, for whoever reads the books. */
export async function readErpRestoreStanding(ctx: RequestContext): Promise<ErpRestoreHoldView> {
    await assertErp(ctx, 'view', 'ModuleDispatchHold', ctx.tenantId);
    return runInTenantContext(ctx, async (db) => erpRestoreHoldView(ctx, await readOpenModuleDispatchHold(db, ctx.tenantId, 'ERP')));
}

export function erpRestoreNotHeld(): ConflictError {
    return new ConflictError('ERP is not held after a restore.', { reason: 'ERP_RESTORE_NOT_HELD' });
}

/** The open hold, read in the caller's transaction, or a refusal. */
export async function openErpHoldInTx(db: PrismaTx, tenantId: string): Promise<ErpHoldRow> {
    const row = await readOpenModuleDispatchHold(db, tenantId, 'ERP');
    if (!row) throw erpRestoreNotHeld();
    return row;
}
