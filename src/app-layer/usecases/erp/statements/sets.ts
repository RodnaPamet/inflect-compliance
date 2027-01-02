/**
 * A year's statement sets (Inflect Business P18.3): prepared by one person,
 * submitted, and approved by another.
 *
 * A set is frozen when it is prepared. A draft may hold blockers and names
 * them, and is not submitted while it does. Submitting and approving read
 * the ledger again under the book's lock: when anything moved the set is
 * marked out of date, that stays recorded, and the person is told to prepare
 * it again. An approved set never changes. A correction is a new revision with
 * the differences from the one before it, and the old one is kept, superseded
 * when the new one is approved.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { statementDifferences, type StoredComparatives, type StoredDifference, type StoredStatements, type StoredUnmapped } from '@/lib/erp/statements/content';
import type { StatementCheck } from '@/lib/erp/statements/builder';
import type { BridgeLine } from '@/lib/erp/statements/comparatives';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { cleanFiscalYear, readStatementSourceInTx, STATEMENT_BASES, type StatementBasis } from './source';
import { asStored } from './support';
import { approvedAloneInTx, oneClosePersonAllowedInTx } from '../close/approver';
import { activityReportsMovedInTx } from '../year-end/activity-standing';

export const STATEMENT_RETURN_CODES = ['FIGURES_WRONG', 'MAPPING_WRONG', 'COMPARATIVES_WRONG', 'PROFILE_WRONG', 'OTHER'] as const;
export type StatementReturnCode = (typeof STATEMENT_RETURN_CODES)[number];
const OPEN = ['DRAFT', 'PENDING_APPROVAL'] as const;

const headSelect = {
    id: true, bookId: true, fiscalYear: true, revision: true, statementBasis: true, framework: true, currency: true, profileId: true, profileHash: true,
    closeRunIds: true, inputHash: true, priorSetId: true, blockerCount: true, contentHash: true, setStatus: true, preparedByUserId: true, submittedByUserId: true,
    submittedAt: true, approvedByUserId: true, approvedAlone: true, approvedAt: true, correctionRequiredAt: true, correctionReopeningId: true, closedCode: true, closedByUserId: true,
    closedAt: true, commandHash: true, version: true, createdAt: true,
} as const satisfies Prisma.ErpStatementSetSelect;
const setSelect = {
    ...headSelect, statementsJson: true, comparativesJson: true, bridgeJson: true, unmappedJson: true, checksJson: true, differencesJson: true,
} as const satisfies Prisma.ErpStatementSetSelect;
type HeadRow = Prisma.ErpStatementSetGetPayload<{ select: typeof headSelect }>;
export type StatementSetRow = Prisma.ErpStatementSetGetPayload<{ select: typeof setSelect }>;

/** What the content hash covers: everything a reader sees and what it was made from. */
type Hashed = Pick<StatementSetRow,
    'bookId' | 'fiscalYear' | 'revision' | 'statementBasis' | 'framework' | 'currency' | 'profileHash' | 'inputHash'
    | 'statementsJson' | 'comparativesJson' | 'bridgeJson' | 'unmappedJson' | 'checksJson' | 'differencesJson'>;

export function statementContentHash(s: Hashed): string {
    return contentHashOf({
        bookId: s.bookId, fiscalYear: s.fiscalYear, revision: s.revision, basis: s.statementBasis, framework: s.framework, currency: s.currency,
        profileHash: s.profileHash, inputHash: s.inputHash, statements: s.statementsJson, comparatives: s.comparativesJson, bridge: s.bridgeJson,
        unmapped: s.unmappedJson, checks: s.checksJson, differences: s.differencesJson,
    });
}

function headView(row: HeadRow) {
    const { commandHash: _commandHash, ...rest } = row;
    return rest;
}

export function statementSetView(row: StatementSetRow) {
    const { commandHash: _c, statementsJson, comparativesJson, bridgeJson, unmappedJson, checksJson, differencesJson, ...rest } = row;
    return {
        ...rest,
        statements: statementsJson as unknown as StoredStatements, comparatives: comparativesJson as unknown as StoredComparatives,
        bridge: bridgeJson as unknown as BridgeLine[], unmapped: unmappedJson as unknown as StoredUnmapped[],
        checks: checksJson as unknown as StatementCheck[], differences: differencesJson as unknown as StoredDifference[],
        integrity: statementContentHash(row) === row.contentHash ? 'VERIFIED' as const : 'ALTERED' as const,
    };
}
export type ErpStatementSetView = ReturnType<typeof statementSetView>;

export async function readStatementSetInTx(db: PrismaTx, ctx: RequestContext, bookId: string, setId: string): Promise<StatementSetRow> {
    if (!isErpRecordId(bookId) || !isErpRecordId(setId)) throw notFound('Financial statements not found.');
    const row = await db.erpStatementSet.findFirst({ where: { id: setId, bookId, tenantId: ctx.tenantId }, select: setSelect });
    if (!row) throw notFound('Financial statements not found.');
    return row;
}

export function statementAudit(event: string, s: Pick<HeadRow, 'bookId' | 'fiscalYear' | 'revision' | 'statementBasis' | 'setStatus' | 'contentHash'>, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: s.bookId, fiscalYear: s.fiscalYear, revision: s.revision, statementBasis: s.statementBasis, setStatus: s.setStatus,
        contentHash: s.contentHash, ...more,
    };
}

async function moveSet(db: PrismaTx, ctx: RequestContext, from: StatementSetRow, data: Prisma.ErpStatementSetUncheckedUpdateManyInput): Promise<StatementSetRow> {
    const moved = await db.erpStatementSet.updateMany({ where: { id: from.id, tenantId: ctx.tenantId, version: from.version }, data: { ...data, version: from.version + 1 } });
    if (moved.count !== 1) throw erpStaleVersion('set of statements', headView(from));
    return readStatementSetInTx(db, ctx, from.bookId, from.id);
}

// ─── Prepare ──────────────────────────────────────────────────────────────

export interface PrepareErpStatementsInput { readonly commandId: string; readonly fiscalYear: number; readonly basis: StatementBasis }

/** The profile a year is prepared under, or a refusal naming what is missing. */
async function approvedProfile(db: PrismaTx, ctx: RequestContext, bookId: string, fiscalYear: number) {
    const profile = await db.erpReportingProfile.findFirst({
        where: { tenantId: ctx.tenantId, bookId, fiscalYear, profileStatus: 'APPROVED' }, select: { id: true, contentHash: true, framework: true },
    });
    if (!profile) throw new ConflictError('Approve what the year\'s statements must hold first.', { reason: 'ERP_REPORTING_PROFILE_MISSING', fiscalYear });
    if (profile.framework !== 'NAS') {
        throw new ConflictError('Statements are prepared under the national standards only. IFRS is not supported.', { reason: 'ERP_STATEMENT_FRAMEWORK_UNSUPPORTED', framework: profile.framework });
    }
    return profile;
}

export async function prepareErpStatements(ctx: RequestContext, bookId: string, input: PrepareErpStatementsInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpBook', bookId);
    const commandId = assertErpCommandId(input.commandId);
    const fiscalYear = cleanFiscalYear(input.fiscalYear);
    const basis = oneOf(input.basis, STATEMENT_BASES, 'basis');
    const commandHash = erpFingerprint({ by: ctx.userId, bookId, fiscalYear, basis });
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        await lockTaxBook(db, bookId);
        const earlier = await db.erpStatementSet.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: setSelect });
        if (earlier) {
            if (earlier.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...statementSetView(earlier), replayed: true };
        }
        const profile = await approvedProfile(db, ctx, bookId, fiscalYear);
        const source = await readStatementSourceInTx(db, ctx, bookId, fiscalYear, basis, profile.contentHash);
        const last = await db.erpStatementSet.findFirst({ where: { tenantId: ctx.tenantId, bookId, fiscalYear }, orderBy: { revision: 'desc' }, select: setSelect });
        const live = await db.erpStatementSet.findMany({
            where: { tenantId: ctx.tenantId, bookId, fiscalYear, statementBasis: basis, setStatus: { in: [...OPEN, 'APPROVED'] } }, select: setSelect, take: 100,
        });
        const inReview = live.find((s) => s.setStatus === 'PENDING_APPROVAL');
        if (inReview) throw new ConflictError('Statements for this year wait for approval. Decide or withdraw them first.', { reason: 'ERP_STATEMENTS_IN_REVIEW', setId: inReview.id });
        const same = live.find((s) => s.setStatus === 'APPROVED' && s.inputHash === source.inputHash && s.correctionRequiredAt === null);
        if (same) throw new ConflictError('Nothing changed since these statements were approved.', { reason: 'ERP_STATEMENTS_UNCHANGED', setId: same.id });
        for (const draft of live.filter((s) => s.setStatus === 'DRAFT')) { // guardrail-allow: n+1 — at most one open draft per basis exists.
            const closed = await moveSet(db, ctx, draft, { setStatus: 'WITHDRAWN', closedCode: 'REPLACED', closedByUserId: ctx.userId ?? null, closedAt: now });
            await logEvent(db, ctx, { action: 'ERP_STATEMENTS_WITHDRAWN', entityType: 'ErpStatementSet', entityId: closed.id, detailsJson: statementAudit('erp_statements_withdrawn', closed, { closedCode: 'REPLACED' }) });
        }
        // What a corrected set changed is read against the set it will replace, not against a draft nobody approved.
        const compared = live.find((s) => s.setStatus === 'APPROVED') ?? last;
        const content = asStored(source.content);
        const frozen: Hashed = {
            bookId, fiscalYear, revision: (last?.revision ?? 0) + 1, statementBasis: basis, framework: profile.framework, currency: source.currency,
            profileHash: profile.contentHash, inputHash: source.inputHash, statementsJson: content.statements as unknown as Prisma.JsonValue,
            comparativesJson: content.comparatives as unknown as Prisma.JsonValue, bridgeJson: content.bridge as unknown as Prisma.JsonValue,
            unmappedJson: content.unmapped as unknown as Prisma.JsonValue, checksJson: content.checks as unknown as Prisma.JsonValue,
            differencesJson: asStored(statementDifferences(content.statements, compared ? compared.statementsJson as unknown as StoredStatements : null)) as unknown as Prisma.JsonValue,
        };
        const row = await db.erpStatementSet.create({
            data: {
                ...frozen, statementsJson: asJson(frozen.statementsJson), comparativesJson: asJson(frozen.comparativesJson), bridgeJson: asJson(frozen.bridgeJson),
                unmappedJson: asJson(frozen.unmappedJson), checksJson: asJson(frozen.checksJson), differencesJson: asJson(frozen.differencesJson),
                tenantId: ctx.tenantId, profileId: profile.id, closeRunIds: [...source.closeRunIds], priorSetId: compared?.id ?? null, blockerCount: content.blockerCount,
                contentHash: statementContentHash(frozen), preparedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: setSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_STATEMENTS_PREPARED', entityType: 'ErpStatementSet', entityId: row.id,
            detailsJson: statementAudit('erp_statements_prepared', row, { blockerCount: row.blockerCount, priorSetId: row.priorSetId, inputHash: row.inputHash }),
        });
        return { ...statementSetView(row), replayed: false };
    }, { timeout: 60_000 });
}

// ─── Submit, approve, return, withdraw ────────────────────────────────────

type Advance = { kind: 'STALE' } | { kind: 'SELF' } | { kind: 'OK'; row: StatementSetRow; replayed: boolean };

function assertStep(row: StatementSetRow, from: string, expectedVersion: number): void {
    if (row.setStatus !== from) throw new ConflictError('The statements are not at this step.', { reason: 'ERP_STATEMENTS_STATE', setStatus: row.setStatus });
    if (row.version !== expectedVersion) throw erpStaleVersion('set of statements', headView(row));
}

/** Whether the ledger, the mapping, the closes and the profile still say what the set was made from. */
async function isCurrent(db: PrismaTx, ctx: RequestContext, row: StatementSetRow): Promise<boolean> {
    const profile = await db.erpReportingProfile.findFirst({
        where: { tenantId: ctx.tenantId, bookId: row.bookId, fiscalYear: row.fiscalYear, profileStatus: 'APPROVED' }, select: { contentHash: true },
    });
    if (profile?.contentHash !== row.profileHash) return false;
    const now = await readStatementSourceInTx(db, ctx, row.bookId, row.fiscalYear, row.statementBasis as StatementBasis, row.profileHash);
    return now.inputHash === row.inputHash;
}

async function markOutOfDate(db: PrismaTx, ctx: RequestContext, row: StatementSetRow, now: Date): Promise<void> {
    const closed = await moveSet(db, ctx, row, { setStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED', closedByUserId: ctx.userId ?? null, closedAt: now });
    await logEvent(db, ctx, { action: 'ERP_STATEMENTS_INVALIDATED', entityType: 'ErpStatementSet', entityId: closed.id, detailsJson: statementAudit('erp_statements_invalidated', closed, { why: 'SOURCE_CHANGED' }) });
}

/** Thrown after the commit, so the set stays marked as out of date. */
function sourceChanged(): never {
    throw new ConflictError('An entry, a mapping or a month changed. Prepare the statements again.', { reason: 'ERP_STATEMENTS_SOURCE_CHANGED' });
}

function assertUnaltered(row: StatementSetRow): void {
    if (statementContentHash(row) !== row.contentHash) {
        throw new ConflictError('The stored statements are not the ones that were prepared. Do not use them.', { reason: 'ERP_STATEMENTS_ALTERED' });
    }
}

export async function submitErpStatements(ctx: RequestContext, bookId: string, setId: string, input: { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStatementSet', setId);
    const outcome = await runInTenantContext(ctx, async (db): Promise<Advance> => {
        await lockTaxBook(db, (await readStatementSetInTx(db, ctx, bookId, setId)).bookId);
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        if (row.setStatus === 'PENDING_APPROVAL' && row.version === input.expectedVersion + 1 && row.submittedByUserId === ctx.userId) return { kind: 'OK', row, replayed: true };
        assertStep(row, 'DRAFT', input.expectedVersion);
        if (row.blockerCount > 0) {
            throw new ConflictError('These statements have open differences. Resolve them and prepare the statements again.', {
                reason: 'ERP_STATEMENTS_BLOCKED', checks: statementSetView(row).checks.filter((c) => !c.passes).map((c) => c.check),
            });
        }
        assertUnaltered(row);
        if (!(await isCurrent(db, ctx, row))) { await markOutOfDate(db, ctx, row, now); return { kind: 'STALE' }; }
        const next = await moveSet(db, ctx, row, { setStatus: 'PENDING_APPROVAL', submittedByUserId: ctx.userId, submittedAt: now });
        await logEvent(db, ctx, { action: 'ERP_STATEMENTS_SUBMITTED', entityType: 'ErpStatementSet', entityId: next.id, detailsJson: statementAudit('erp_statements_submitted', next) });
        return { kind: 'OK', row: next, replayed: false };
    }, { timeout: 60_000 });
    if (outcome.kind !== 'OK') sourceChanged();
    return { ...statementSetView(outcome.row), replayed: outcome.replayed };
}

export async function approveErpStatements(ctx: RequestContext, bookId: string, setId: string, input: { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpStatementSet', setId);
    const outcome = await runInTenantContext(ctx, async (db): Promise<Advance> => {
        await lockTaxBook(db, (await readStatementSetInTx(db, ctx, bookId, setId)).bookId);
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        if (row.setStatus === 'APPROVED' && row.version === input.expectedVersion + 1 && row.approvedByUserId === ctx.userId) return { kind: 'OK', row, replayed: true };
        const approvedAlone = await approvedAloneInTx(db, ctx, bookId, row.preparedByUserId, row.submittedByUserId);
        if (approvedAlone === null) return { kind: 'SELF' };
        assertStep(row, 'PENDING_APPROVAL', input.expectedVersion);
        assertUnaltered(row);
        if (!(await isCurrent(db, ctx, row))) { await markOutOfDate(db, ctx, row, now); return { kind: 'STALE' }; }
        // The old statements leave first: a year has one approved final set.
        const old = await db.erpStatementSet.findMany({
            where: { tenantId: ctx.tenantId, bookId, fiscalYear: row.fiscalYear, statementBasis: row.statementBasis, setStatus: 'APPROVED' }, select: setSelect, take: 10,
        });
        for (const o of old) { // guardrail-allow: n+1 — a year has one approved set per basis.
            const gone = await moveSet(db, ctx, o, { setStatus: 'SUPERSEDED', closedCode: 'CORRECTED', closedByUserId: ctx.userId, closedAt: now });
            await logEvent(db, ctx, { action: 'ERP_STATEMENTS_SUPERSEDED', entityType: 'ErpStatementSet', entityId: gone.id, detailsJson: statementAudit('erp_statements_superseded', gone, { bySetId: row.id }) });
        }
        if (old.length > 0 && row.statementBasis === 'FINAL') await activityReportsMovedInTx(db, ctx, bookId, [row.fiscalYear], 'STATEMENTS_CORRECTED', now);
        const next = await moveSet(db, ctx, row, { setStatus: 'APPROVED', approvedByUserId: ctx.userId, approvedAlone, approvedAt: now });
        await logEvent(db, ctx, {
            action: 'ERP_STATEMENTS_APPROVED', entityType: 'ErpStatementSet', entityId: next.id,
            detailsJson: statementAudit('erp_statements_approved', next, { supersededSetIds: old.map((o) => o.id), approvedAlone }),
        });
        return { kind: 'OK', row: next, replayed: false };
    }, { timeout: 60_000 });
    if (outcome.kind === 'SELF') {
        await recordErpDenial(ctx, 'ErpStatementSet', setId, 'ERP_STATEMENTS_SELF_APPROVAL');
        throw forbidden('Another person approves the statements you prepared or submitted.', { reason: 'ERP_STATEMENTS_SELF_APPROVAL' });
    }
    if (outcome.kind !== 'OK') sourceChanged();
    return { ...statementSetView(outcome.row), replayed: outcome.replayed };
}

async function closeSet(
    ctx: RequestContext, bookId: string, setId: string, expectedVersion: number, now: Date,
    step: { readonly from: readonly string[]; readonly to: 'RETURNED' | 'WITHDRAWN'; readonly closedCode: string; readonly action: string; readonly event: string },
) {
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readStatementSetInTx(db, ctx, bookId, setId)).bookId);
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        if (row.setStatus === step.to && row.version === expectedVersion + 1 && row.closedByUserId === ctx.userId && row.closedCode === step.closedCode) {
            return { ...statementSetView(row), replayed: true };
        }
        assertStep(row, step.from.includes(row.setStatus) ? row.setStatus : step.from[0], expectedVersion);
        const next = await moveSet(db, ctx, row, { setStatus: step.to, closedCode: step.closedCode, closedByUserId: ctx.userId, closedAt: now });
        await logEvent(db, ctx, { action: step.action, entityType: 'ErpStatementSet', entityId: next.id, detailsJson: statementAudit(step.event, next, { closedCode: step.closedCode }) });
        return { ...statementSetView(next), replayed: false };
    });
}

/** The approver sends the set back, naming why by a code. */
export async function returnErpStatements(ctx: RequestContext, bookId: string, setId: string, input: { readonly expectedVersion: number; readonly code: StatementReturnCode }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpStatementSet', setId);
    const closedCode = oneOf(input.code, STATEMENT_RETURN_CODES, 'code');
    return closeSet(ctx, bookId, setId, input.expectedVersion, now, { from: ['PENDING_APPROVAL'], to: 'RETURNED', closedCode, action: 'ERP_STATEMENTS_RETURNED', event: 'erp_statements_returned' });
}

export async function withdrawErpStatements(ctx: RequestContext, bookId: string, setId: string, input: { readonly expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpStatementSet', setId);
    return closeSet(ctx, bookId, setId, input.expectedVersion, now, { from: OPEN, to: 'WITHDRAWN', closedCode: 'WITHDRAWN', action: 'ERP_STATEMENTS_WITHDRAWN', event: 'erp_statements_withdrawn' });
}

// ─── Reads ────────────────────────────────────────────────────────────────

/** What the caller may do now, decided as the commands decide it. */
function setAffordances(ctx: RequestContext, row: HeadRow, onePerson: boolean) {
    const person = isErpPerson(ctx);
    const manage = person && holdsErpKey(ctx, 'accounting_manage');
    const approve = person && holdsErpKey(ctx, 'accounting_approve');
    const signable = row.setStatus === 'APPROVED' && row.statementBasis === 'FINAL' && row.correctionRequiredAt === null;
    return {
        submit: manage && row.setStatus === 'DRAFT' && row.blockerCount === 0,
        approve: approve && row.setStatus === 'PENDING_APPROVAL' && (onePerson || (row.preparedByUserId !== ctx.userId && row.submittedByUserId !== ctx.userId)),
        return: approve && row.setStatus === 'PENDING_APPROVAL',
        withdraw: manage && (OPEN as readonly string[]).includes(row.setStatus),
        recordSignature: manage && signable, preparePublication: manage && signable,
    };
}

export async function getErpStatements(ctx: RequestContext, bookId: string, setId: string) {
    await assertErp(ctx, 'view', 'ErpStatementSet', setId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readStatementSetInTx(db, ctx, bookId, setId);
        const onePersonAllowed = await oneClosePersonAllowedInTx(db, ctx, row.bookId);
        return { ...statementSetView(row), onePersonAllowed, can: setAffordances(ctx, row, onePersonAllowed) };
    });
}

export interface ErpStatementListQuery { readonly fiscalYear?: number; readonly basis?: StatementBasis; readonly limit?: number; readonly cursor?: string }

/** A book's sets without their figures, latest year and revision first. */
export async function listErpStatements(ctx: RequestContext, bookId: string, query: ErpStatementListQuery = {}) {
    await assertErp(ctx, 'view', 'ErpBook', bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        await readTaxBook(db, ctx, bookId);
        const rows = await db.erpStatementSet.findMany({
            where: {
                tenantId: ctx.tenantId, bookId, ...(query.fiscalYear !== undefined ? { fiscalYear: cleanFiscalYear(query.fiscalYear) } : {}),
                ...(query.basis ? { statementBasis: oneOf(query.basis, STATEMENT_BASES, 'basis') } : {}),
            },
            select: headSelect, orderBy: [{ fiscalYear: 'desc' }, { revision: 'desc' }, { id: 'desc' }], take: take + 1,
            ...(query.cursor ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        const onePerson = await oneClosePersonAllowedInTx(db, ctx, bookId);
        return {
            items: page.map((r) => ({ ...headView(r), can: setAffordances(ctx, r, onePerson) })), nextCursor: rows.length > take ? page[page.length - 1].id : null,
            can: { prepare: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') },
        };
    });
}
