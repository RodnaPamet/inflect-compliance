/**
 * One corporate tax or SAF-T packet, from its first figure to its approval
 * (Inflect Business P19).
 *
 * A packet is prepared in bounded steps, so a month of any size is written
 * without holding a transaction open. Its content is frozen when the last
 * step ends. Approval binds to one hash of the figures, the files, the rules
 * and every warning somebody accepted by name, and is refused once anything
 * the packet was built from has changed. A correction is a new revision that
 * names the settled one; nothing is ever edited or deleted.
 *
 * An approved packet is settled only by the authority's own decision, which
 * is recorded on an attempt (`attempts.ts`), never by a receipt.
 */
import { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { ConflictError, forbidden, internal, notFound } from '@/lib/errors/types';
import { contentHashOf, sha256Hex } from '@/lib/erp/vat/hash';
import { ERP_TAX_PACKAGES_ACTIVE } from '@/lib/erp/tax-brake';
import { ERP_FILING_DISPATCH_ACTIVE } from '@/lib/erp/filing/brake';
import { filingDeadline } from '@/lib/erp/filing/calendar';
import {
    ERP_PACKET_PART_KINDS, ERP_PACKET_SERVICES, ERP_PACKET_STATUSES, ERP_PACKET_WITHDRAW_CODES, FILING_FINDINGS_MAX, filingPeriodBounds,
    OPEN_ATTEMPT_STATUSES, OPEN_PACKET_STATUSES, warningCodesOf, type ErpDatasetKind, type ErpPacketPartKind, type ErpPacketService,
    type FilingFinding,
} from '@/lib/erp/filing/contract';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook, sofiaDay } from '../tax-support';
import { amendmentOf, correctionBasisRefusalInTx, rulesRefusalInTx } from './amendments';
import type { FilingBook, FilingPacketService } from './packet-service';
import { packetServiceOf } from './services';
import { cleanFilingPeriod, filingOnePersonAllowedInTx, scopeInForceInTx } from './support';
import { assertErpEffectsOpenInTx } from '../cutover/authority';
import { acceptedMonthlyFilesInTx } from './standing';

export const ERP_FILING_PACKET_CONTRACT = 'inflect-erp-filing-packet/1';

const packetSelect = {
    id: true, bookId: true, filingService: true, datasetKind: true, periodLabel: true, revision: true, packetStatus: true, rulesetVersion: true, rulesetHash: true,
    sourceHash: true, contentHash: true, contentJson: true, buildJson: true, findingsJson: true, blockerCount: true, warningCount: true, warningCodes: true,
    acceptedWarnings: true, contributorUserIds: true, preparedByUserId: true, submittedByUserId: true, submittedAt: true, approvedByUserId: true, approvedAlone: true,
    approvedAt: true, packetHash: true, amendsPacketId: true, amendmentBasis: true, settledOutcome: true, settledAt: true, closedCode: true, closedByUserId: true,
    closedAt: true, commandId: true, commandHash: true, version: true, createdAt: true,
    parts: { orderBy: [{ partKind: 'asc' }, { partNo: 'asc' }], select: { partKind: true, partNo: true, partSha256: true, byteLength: true, recordCount: true } },
} as const satisfies Prisma.ErpFilingPacketSelect;
export type FilingPacketRow = Prisma.ErpFilingPacketGetPayload<{ select: typeof packetSelect }>;

/**
 * The hash of a file kept in pieces. A service that splits a file joins it
 * once, to check it, and states the whole file's size and hash in its frozen
 * content. Null when it stated none, or stated another file's.
 */
function wholeFileHash(content: unknown, byteLength: number): string | null {
    const stated = (content ?? {}) as { sha256?: unknown; byteLength?: unknown };
    return typeof stated.sha256 === 'string' && /^[0-9a-f]{64}$/.test(stated.sha256) && stated.byteLength === byteLength ? stated.sha256 : null;
}

/** A packet as a screen reads it: what it says and every step taken, without its working state. */
export function filingPacketView(p: FilingPacketRow) {
    const { buildJson, commandId, commandHash, contentJson, findingsJson, parts, ...row } = p;
    const files = [...new Set(parts.map((x) => x.partKind))].map((partKind) => {
        const own = parts.filter((x) => x.partKind === partKind);
        const byteLength = own.reduce((n, x) => n + x.byteLength, 0);
        return { partKind, pieces: own.length, byteLength, recordCount: own.reduce((n, x) => n + x.recordCount, 0), sha256: own.length === 1 ? own[0].partSha256 : wholeFileHash(contentJson, byteLength) };
    });
    return { ...row, content: contentJson, findings: (findingsJson ?? []) as unknown as FilingFinding[], files };
}

export async function readFilingPacketInTx(db: PrismaTx, ctx: RequestContext, packetId: string): Promise<FilingPacketRow> {
    if (!isErpRecordId(packetId)) throw notFound('Filing packet not found.');
    const row = await db.erpFilingPacket.findFirst({ where: { id: packetId, tenantId: ctx.tenantId }, select: packetSelect });
    if (!row) throw notFound('Filing packet not found.');
    return row;
}

function auditDetails(event: string, p: FilingPacketRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: p.bookId, service: p.filingService, periodLabel: p.periodLabel, revision: p.revision, packetStatus: p.packetStatus,
        contentHash: p.contentHash, ...more,
    };
}

function assertPacketsActive(): void {
    if (!ERP_TAX_PACKAGES_ACTIVE) throw new ConflictError('Preparing and approving returns is paused.', { reason: 'ERP_TAX_PAUSED' });
}

const serviceOf = (p: Pick<FilingPacketRow, 'filingService'>): FilingPacketService => packetServiceOf(p.filingService);

function rulesFor(service: FilingPacketService, periodLabel: string): { version: string; hash: string } {
    const rules = service.rulesOf(periodLabel);
    if (!rules) throw new ConflictError('No rules cover this period yet.', { reason: 'ERP_FILING_NO_RULES', periodLabel });
    return rules;
}

async function moveFilingPacketInTx(db: PrismaTx, ctx: RequestContext, from: FilingPacketRow, data: Prisma.ErpFilingPacketUncheckedUpdateManyInput): Promise<FilingPacketRow> {
    const moved = await db.erpFilingPacket.updateMany({
        where: { id: from.id, tenantId: ctx.tenantId, version: from.version }, data: { ...data, version: from.version + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('filing packet', filingPacketView(from));
    return readFilingPacketInTx(db, ctx, from.id);
}

// ─── Prepare ──────────────────────────────────────────────────────────────

/** Start a period's packet. It is written by `continueErpFilingPacket`, one step at a time. */
export async function prepareErpFilingPacket(
    ctx: RequestContext, input: { bookId: string; service: ErpPacketService; periodLabel: string; correctsPacketId?: string; commandId: string }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpFilingPacket', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const code = oneOf(input.service, ERP_PACKET_SERVICES, 'service');
    const { periodLabel, datasetKind } = cleanFilingPeriod(code, input.periodLabel);
    const service = packetServiceOf(code);
    const commandHash = erpFingerprint({ bookId: input.bookId, service: code, periodLabel, corrects: input.correctsPacketId ?? null, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpFilingPacket.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: { id: true, commandHash: true } });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...filingPacketView(await readFilingPacketInTx(db, ctx, before.id)), replayed: true };
        }
        assertPacketsActive();
        const open = await db.erpFilingPacket.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, filingService: code, periodLabel, packetStatus: { in: [...OPEN_PACKET_STATUSES] }, settledOutcome: null },
            select: { id: true, packetStatus: true },
        });
        if (open) throw new ConflictError('This period already has a packet under way.', { reason: 'ERP_FILING_PACKET_OPEN', packetId: open.id, packetStatus: open.packetStatus });
        const scope = await scopeInForceInTx(db, ctx, book.id, code, periodLabel);
        if (scope?.scopeDecision !== 'IN_SCOPE') {
            throw scope
                ? new ConflictError('It was approved that this filing is not owed for the period.', { reason: 'ERP_FILING_OUT_OF_SCOPE', positionId: scope.id })
                : new ConflictError('Nobody has approved whether this filing is owed for the period.', { reason: 'ERP_FILING_SCOPE_NOT_DECIDED' });
        }
        const rules = rulesFor(service, periodLabel);
        const amendment = await amendmentOf(db, ctx, book.id, service, periodLabel, input.correctsPacketId, sofiaDay(now));
        const sourceHash = await service.readSourceHash(db, ctx, book, periodLabel);
        const last = await db.erpFilingPacket.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, filingService: code, periodLabel }, orderBy: { revision: 'desc' }, select: { revision: true },
        });
        const created = await db.erpFilingPacket.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, filingService: code, datasetKind, periodLabel, revision: (last?.revision ?? 0) + 1, packetStatus: 'BUILDING',
                rulesetVersion: rules.version, rulesetHash: rules.hash, sourceHash, contributorUserIds: [ctx.userId as string], preparedByUserId: ctx.userId as string,
                ...amendment, commandId, commandHash,
            },
            select: { id: true },
        });
        const row = await readFilingPacketInTx(db, ctx, created.id);
        await logEvent(db, ctx, {
            action: 'ERP_FILING_PACKET_STARTED', entityType: 'ErpFilingPacket', entityId: row.id,
            detailsJson: auditDetails('erp_filing_packet_started', row, { amendsPacketId: row.amendsPacketId, amendmentBasis: row.amendmentBasis }),
        });
        return { ...filingPacketView(row), replayed: false };
    });
}

/**
 * Write the next piece of a packet under way. Called until it is a draft.
 * A step that failed changed nothing, so it is simply asked for again.
 */
export async function continueErpFilingPacket(ctx: RequestContext, packetId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpFilingPacket', packetId);
    const outcome = await runInTenantContext(ctx, async (db) => {
        const first = await readFilingPacketInTx(db, ctx, packetId);
        const book: FilingBook = await readTaxBook(db, ctx, first.bookId);
        await lockTaxBook(db, book.id);
        const p = await readFilingPacketInTx(db, ctx, packetId);
        // The step asked for was already written by an answer that got lost.
        if (p.packetStatus !== 'INVALIDATED' && p.packetStatus !== 'WITHDRAWN' && p.version === input.expectedVersion + 1) return { row: p, stale: false, replayed: true };
        assertPacketsActive();
        if (p.packetStatus !== 'BUILDING') throw new ConflictError('The packet is not at this step.', { reason: 'ERP_FILING_PACKET_STATE', packetStatus: p.packetStatus });
        if (p.version !== input.expectedVersion) throw erpStaleVersion('filing packet', filingPacketView(p));
        const service = serviceOf(p);
        if (rulesFor(service, p.periodLabel).hash !== p.rulesetHash || (await currentSourceHash(db, ctx, book, p)) !== p.sourceHash) {
            return { row: await invalidateInTx(db, ctx, p, now), stale: true, replayed: false };
        }
        const step = await service.buildStep(db, ctx, book, { ...p, datasetKind: p.datasetKind as ErpDatasetKind }, p.buildJson);
        for (const part of step.parts) {
            // guardrail-allow: n+1 — a step writes at most a few bounded pieces
            await db.erpFilingPacketPart.create({
                data: {
                    tenantId: ctx.tenantId, packetId: p.id, partKind: part.partKind, partNo: part.partNo, partSha256: sha256Hex(part.bytes), byteLength: part.bytes.length,
                    recordCount: part.recordCount, filingPartBase64: Buffer.from(part.bytes).toString('base64'),
                },
            });
        }
        // Whoever wrote a piece of it worked on it, so they do not approve it as a second person.
        const wrote = [...p.contributorUserIds, p.preparedByUserId, ctx.userId as string];
        if (!step.done) {
            const row = await moveFilingPacketInTx(db, ctx, p, { buildJson: asJson(step.state), contributorUserIds: [...new Set(wrote)].sort() });
            return { row, stale: false, replayed: false };
        }
        const parts = await db.erpFilingPacketPart.findMany({
            where: { tenantId: ctx.tenantId, packetId: p.id }, orderBy: [{ partKind: 'asc' }, { partNo: 'asc' }], take: 2_000, select: { partKind: true, partNo: true, partSha256: true },
        });
        const blockers = step.findings.filter((f) => f.severity === 'BLOCKER');
        const warnings = step.findings.filter((f) => f.severity === 'WARNING');
        const content = asJson(step.content);
        const row = await moveFilingPacketInTx(db, ctx, p, {
            packetStatus: 'DRAFT', buildJson: Prisma.DbNull, contentJson: content,
            contentHash: contentHashOf({ contract: ERP_FILING_PACKET_CONTRACT, service: p.filingService, periodLabel: p.periodLabel, content, parts }),
            findingsJson: asJson([...blockers, ...warnings].slice(0, FILING_FINDINGS_MAX)), blockerCount: blockers.length, warningCount: warnings.length,
            warningCodes: warningCodesOf(step.findings), contributorUserIds: [...new Set([...wrote, ...step.contributorUserIds])].sort(),
        });
        await logEvent(db, ctx, {
            action: 'ERP_FILING_PACKET_PREPARED', entityType: 'ErpFilingPacket', entityId: row.id,
            detailsJson: auditDetails('erp_filing_packet_prepared', row, { blockerCount: row.blockerCount, warningCount: row.warningCount, amendsPacketId: row.amendsPacketId }),
        });
        return { row, stale: false, replayed: false };
    });
    if (outcome.stale) throw sourceChanged();
    return { ...filingPacketView(outcome.row), replayed: outcome.replayed };
}

const sourceChanged = (): ConflictError =>
    new ConflictError('A record this was prepared from changed. Prepare it again.', { reason: 'ERP_FILING_SOURCE_CHANGED' });

/** The source hash as it reads now, or null when the period can no longer be prepared at all. */
async function currentSourceHash(db: PrismaTx, ctx: RequestContext, book: FilingBook, p: FilingPacketRow): Promise<string | null> {
    try {
        return await serviceOf(p).readSourceHash(db, ctx, book, p.periodLabel);
    } catch (e) {
        if (e instanceof ConflictError) return null;
        throw e;
    }
}

/** Whether today's records and rules still give this packet. An attempt asks it again before anything leaves. */
export async function filingPacketIsCurrentInTx(db: PrismaTx, ctx: RequestContext, p: FilingPacketRow): Promise<boolean> {
    const book = await readTaxBook(db, ctx, p.bookId);
    return serviceOf(p).rulesOf(p.periodLabel)?.hash === p.rulesetHash && (await currentSourceHash(db, ctx, book, p)) === p.sourceHash;
}

async function invalidateInTx(db: PrismaTx, ctx: RequestContext, p: FilingPacketRow, now: Date): Promise<FilingPacketRow> {
    const row = await moveFilingPacketInTx(db, ctx, p, { packetStatus: 'INVALIDATED', closedCode: 'SOURCE_CHANGED', closedByUserId: ctx.userId, closedAt: now });
    await logEvent(db, ctx, {
        action: 'ERP_FILING_PACKET_INVALIDATED', entityType: 'ErpFilingPacket', entityId: row.id,
        detailsJson: auditDetails('erp_filing_packet_invalidated', row, { from: p.packetStatus }),
    });
    return row;
}

// ─── Submit and approve ───────────────────────────────────────────────────

/** Why a packet may not go forward, or null. Asked at submission and again at approval. */
async function refusalToAdvance(db: PrismaTx, ctx: RequestContext, p: FilingPacketRow, now: Date): Promise<ConflictError | null> {
    if (p.blockerCount > 0) return new ConflictError('The packet has findings that stop it.', { reason: 'ERP_FILING_PACKET_BLOCKED', blockerCount: p.blockerCount });
    const today = sofiaDay(now);
    if (today <= filingPeriodBounds(p.periodLabel).endsOn) return new ConflictError('The period has not ended.', { reason: 'ERP_FILING_PERIOD_NOT_ENDED' });
    const scope = await scopeInForceInTx(db, ctx, p.bookId, p.filingService as ErpPacketService, p.periodLabel);
    if (scope?.scopeDecision !== 'IN_SCOPE') return new ConflictError('It is no longer approved that this filing is owed for the period.', { reason: 'ERP_FILING_OUT_OF_SCOPE' });
    return (await correctionBasisRefusalInTx(db, ctx, serviceOf(p), p, now)) ?? rulesRefusalInTx(db, ctx, p);
}

/** The approved packet's hash: the figures and files, what they came from, the rules and the accepted warnings. */
export function filingPacketHashOf(p: Pick<FilingPacketRow, 'contentHash' | 'sourceHash' | 'rulesetVersion' | 'rulesetHash' | 'findingsJson' | 'warningCodes'>): string {
    return contentHashOf({
        contract: ERP_FILING_PACKET_CONTRACT, contentHash: p.contentHash, sourceHash: p.sourceHash, rulesetVersion: p.rulesetVersion, rulesetHash: p.rulesetHash,
        findings: p.findingsJson, acceptedWarnings: p.warningCodes,
    });
}

/** Whether this person prepared or submitted the packet, or stated a figure it repeats. */
function workedOn(p: FilingPacketRow, userId: string | null | undefined): boolean {
    return !!userId && (p.submittedByUserId === userId || p.contributorUserIds.includes(userId));
}

type Advance = { readonly kind: 'OK'; readonly row: FilingPacketRow; readonly replayed: boolean } | { readonly kind: 'STALE' } | { readonly kind: 'SECOND_PERSON' };

/** Move a packet forward, or invalidate it when what it was built from changed. */
async function advance(
    ctx: RequestContext, packetId: string, expectedVersion: number, now: Date,
    step: {
        from: string; to: string; action: string; event: string; separate?: boolean; replay: (p: FilingPacketRow) => boolean; check?: (p: FilingPacketRow) => void;
        data: (p: FilingPacketRow) => Prisma.ErpFilingPacketUncheckedUpdateManyInput;
    },
) {
    const outcome = await runInTenantContext(ctx, async (db): Promise<Advance> => {
        await lockTaxBook(db, (await readFilingPacketInTx(db, ctx, packetId)).bookId);
        const p = await readFilingPacketInTx(db, ctx, packetId);
        if (p.packetStatus === step.to && p.version === expectedVersion + 1 && step.replay(p)) return { kind: 'OK', row: p, replayed: true };
        if (step.separate && workedOn(p, ctx.userId) && !(await filingOnePersonAllowedInTx(db, ctx, p.bookId))) return { kind: 'SECOND_PERSON' };
        assertPacketsActive();
        if (p.packetStatus !== step.from) throw new ConflictError('The packet is not at this step.', { reason: 'ERP_FILING_PACKET_STATE', packetStatus: p.packetStatus });
        if (p.version !== expectedVersion) throw erpStaleVersion('filing packet', filingPacketView(p));
        if (!(await filingPacketIsCurrentInTx(db, ctx, p))) {
            await invalidateInTx(db, ctx, p, now);
            return { kind: 'STALE' };
        }
        const refusal = await refusalToAdvance(db, ctx, p, now);
        if (refusal) throw refusal;
        step.check?.(p);
        if (step.to === 'APPROVED') await assertErpEffectsOpenInTx(db, ctx, { bookId: p.bookId, domain: 'FILINGS', act: 'ISSUE' });
        const row = await moveFilingPacketInTx(db, ctx, p, { packetStatus: step.to, ...step.data(p) });
        await logEvent(db, ctx, {
            action: step.action, entityType: 'ErpFilingPacket', entityId: row.id,
            detailsJson: auditDetails(step.event, row, { packetHash: row.packetHash, approvedAlone: row.approvedAlone, acceptedWarnings: row.acceptedWarnings }),
        });
        return { kind: 'OK', row, replayed: false };
    });
    if (outcome.kind === 'SECOND_PERSON') {
        await recordErpDenial(ctx, 'ErpFilingPacket', packetId, 'ERP_FILING_SELF_APPROVAL');
        throw forbidden('Another person approves what you prepared or stated.', { reason: 'ERP_FILING_SELF_APPROVAL' });
    }
    // Thrown after the commit, so the packet stays marked as out of date.
    if (outcome.kind === 'STALE') throw sourceChanged();
    return { ...filingPacketView(outcome.row), replayed: outcome.replayed };
}

export async function submitErpFilingPacket(ctx: RequestContext, packetId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpFilingPacket', packetId);
    return advance(ctx, packetId, input.expectedVersion, now, {
        from: 'DRAFT', to: 'PENDING_APPROVAL', action: 'ERP_FILING_PACKET_SUBMITTED', event: 'erp_filing_packet_submitted',
        replay: (p) => p.submittedByUserId === ctx.userId, data: () => ({ submittedByUserId: ctx.userId, submittedAt: now }),
    });
}

/** Approve the exact content read, naming every warning it carries. */
export async function approveErpFilingPacket(
    ctx: RequestContext, packetId: string, input: { expectedVersion: number; contentHash: string; acceptedWarnings: string[] }, now = new Date(),
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpFilingPacket', packetId);
    const accepted = [...new Set(input.acceptedWarnings)].sort();
    return advance(ctx, packetId, input.expectedVersion, now, {
        from: 'PENDING_APPROVAL', to: 'APPROVED', separate: true, action: 'ERP_FILING_PACKET_APPROVED', event: 'erp_filing_packet_approved',
        replay: (p) => p.approvedByUserId === ctx.userId && p.contentHash === input.contentHash,
        check: (p) => {
            if (p.contentHash !== input.contentHash) throw new ConflictError('This is not the content you read. Read the packet again.', { reason: 'ERP_FILING_CONTENT_CHANGED' });
            if (accepted.length !== p.warningCodes.length || accepted.some((c, i) => c !== p.warningCodes[i])) {
                throw new ConflictError('Every warning is accepted by name before approval.', { reason: 'ERP_FILING_WARNINGS_NOT_ACCEPTED', warningCodes: p.warningCodes });
            }
        },
        data: (p) => ({
            approvedByUserId: ctx.userId, approvedAlone: workedOn(p, ctx.userId), approvedAt: now, acceptedWarnings: p.warningCodes, packetHash: filingPacketHashOf(p),
        }),
    });
}

/** Send a packet back to whoever prepared it. */
export async function returnErpFilingPacket(ctx: RequestContext, packetId: string, input: { expectedVersion: number }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpFilingPacket', packetId);
    return closePacket(ctx, packetId, input.expectedVersion, 'RETURNED', now);
}

/** Withdraw a packet that no unsettled attempt files. Its bytes stay. */
export async function withdrawErpFilingPacket(ctx: RequestContext, packetId: string, input: { expectedVersion: number; code: string }, now = new Date()) {
    const code = oneOf(input.code, ERP_PACKET_WITHDRAW_CODES, 'code');
    await assertErpPerson(ctx, 'accounting_manage', 'ErpFilingPacket', packetId);
    return closePacket(ctx, packetId, input.expectedVersion, code, now);
}

async function closePacket(ctx: RequestContext, packetId: string, expectedVersion: number, closedCode: string, now: Date) {
    const status = await runInTenantContext(ctx, async (db) => (await readFilingPacketInTx(db, ctx, packetId)).packetStatus);
    if (status === 'APPROVED') await assertErpPerson(ctx, 'accounting_approve', 'ErpFilingPacket', packetId);
    return runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readFilingPacketInTx(db, ctx, packetId)).bookId);
        const p = await readFilingPacketInTx(db, ctx, packetId);
        if (p.packetStatus === 'WITHDRAWN' && p.closedCode === closedCode && p.closedByUserId === ctx.userId && p.version === expectedVersion + 1) {
            return { ...filingPacketView(p), replayed: true };
        }
        const allowed: readonly string[] = closedCode === 'RETURNED' ? ['PENDING_APPROVAL'] : OPEN_PACKET_STATUSES;
        if (p.version !== expectedVersion) throw erpStaleVersion('filing packet', filingPacketView(p));
        if (!allowed.includes(p.packetStatus) || p.settledOutcome) {
            throw new ConflictError('The packet is not at this step.', { reason: 'ERP_FILING_PACKET_STATE', packetStatus: p.packetStatus });
        }
        // Approved since it was first read: the approver's right was not asked for.
        if (p.packetStatus === 'APPROVED' && status !== 'APPROVED') throw erpStaleVersion('filing packet', filingPacketView(p));
        const attempt = await db.erpFilingAttempt.findFirst({
            where: { tenantId: ctx.tenantId, packetId: p.id, attemptStatus: { in: [...OPEN_ATTEMPT_STATUSES] } }, select: { id: true, attemptStatus: true },
        });
        if (attempt) {
            throw new ConflictError('An attempt to file this packet is not settled. Record what happened to it first.', { reason: 'ERP_FILING_ATTEMPT_OPEN', attemptId: attempt.id });
        }
        const row = await moveFilingPacketInTx(db, ctx, p, { packetStatus: 'WITHDRAWN', closedCode, closedByUserId: ctx.userId, closedAt: now });
        await logEvent(db, ctx, {
            action: 'ERP_FILING_PACKET_WITHDRAWN', entityType: 'ErpFilingPacket', entityId: row.id,
            detailsJson: auditDetails('erp_filing_packet_withdrawn', row, { closedCode, from: p.packetStatus }),
        });
        return { ...filingPacketView(row), replayed: false };
    });
}

/** Settle an approved packet by the authority's decision, already recorded on its attempt. Called by the attempt alone. */
export async function settleFilingPacketInTx(db: PrismaTx, ctx: RequestContext, packetId: string, settledOutcome: 'ACCEPTED' | 'REJECTED', now: Date): Promise<FilingPacketRow> {
    const p = await readFilingPacketInTx(db, ctx, packetId);
    if (p.packetStatus !== 'APPROVED' || p.settledOutcome) throw internal('Only an approved packet is settled, and once.');
    const row = await moveFilingPacketInTx(db, ctx, p, { settledOutcome, settledAt: now });
    await logEvent(db, ctx, {
        action: 'ERP_FILING_PACKET_SETTLED', entityType: 'ErpFilingPacket', entityId: row.id, detailsJson: auditDetails('erp_filing_packet_settled', row, { settledOutcome }),
    });
    return row;
}

/** The approved packet an attempt files. It is hashed again, and its files with it. */
export async function readApprovedPacketInTx(db: PrismaTx, ctx: RequestContext, packetId: string): Promise<FilingPacketRow> {
    const p = await readFilingPacketInTx(db, ctx, packetId);
    if (p.packetStatus !== 'APPROVED' || p.settledOutcome) {
        throw new ConflictError('Only an approved packet that was not filed yet is handed off.', { reason: 'ERP_FILING_PACKET_STATE', packetStatus: p.packetStatus });
    }
    const contentHash = contentHashOf({
        contract: ERP_FILING_PACKET_CONTRACT, service: p.filingService, periodLabel: p.periodLabel, content: p.contentJson,
        parts: p.parts.map(({ partKind, partNo, partSha256 }) => ({ partKind, partNo, partSha256 })),
    });
    if (contentHash !== p.contentHash || filingPacketHashOf(p) !== p.packetHash) {
        throw new ConflictError('The packet no longer matches what was approved. Do not file it.', { reason: 'ERP_FILING_PACKET_ALTERED' });
    }
    return p;
}

// ─── The rules and an accountant's opinion on them ────────────────────────

const reviewSelect = { id: true, rulesetVersion: true, rulesetHash: true, reviewOutcome: true, opinionRef: true, reviewedByUserId: true, createdAt: true } as const;

/** The rules a period's packet follows and the opinions on them. */
export async function getErpFilingRules(ctx: RequestContext, input: { bookId: string; service: ErpPacketService; periodLabel: string }) {
    await assertErp(ctx, 'view', 'ErpTaxRulesetReview', input.bookId);
    const code = oneOf(input.service, ERP_PACKET_SERVICES, 'service');
    const { periodLabel } = cleanFilingPeriod(code, input.periodLabel);
    const rules = rulesFor(packetServiceOf(code), periodLabel);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        const reviews = await db.erpTaxRulesetReview.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, rulesetVersion: rules.version }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 20, select: reviewSelect,
        });
        return {
            bookId: book.id, service: code, periodLabel, ...rules, reviews, approved: reviews.find((r) => r.rulesetHash === rules.hash)?.reviewOutcome === 'APPROVED',
            can: { review: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve') },
        };
    });
}

/** Record an accountant's opinion on the exact rules shown. */
export async function reviewErpFilingRules(
    ctx: RequestContext, input: { bookId: string; service: ErpPacketService; periodLabel: string; rulesetHash: string; reviewOutcome: 'APPROVED' | 'REFUSED'; opinionRef: string },
) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxRulesetReview', input.bookId);
    const code = oneOf(input.service, ERP_PACKET_SERVICES, 'service');
    const rules = rulesFor(packetServiceOf(code), cleanFilingPeriod(code, input.periodLabel).periodLabel);
    const reviewOutcome = oneOf(input.reviewOutcome, ['APPROVED', 'REFUSED'] as const, 'reviewOutcome');
    const opinionRef = cleanTaxRef(input.opinionRef, 'opinionRef');
    if (input.rulesetHash !== rules.hash) throw new ConflictError('These are not the rules in force. Read them again.', { reason: 'ERP_TAX_RULES_CHANGED', hash: rules.hash });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const last = await db.erpTaxRulesetReview.findFirst({
            where: { tenantId: ctx.tenantId, bookId: book.id, rulesetVersion: rules.version, rulesetHash: rules.hash }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], select: reviewSelect,
        });
        if (last && last.reviewOutcome === reviewOutcome && last.opinionRef === opinionRef && last.reviewedByUserId === ctx.userId) return { ...last, replayed: true };
        const row = await db.erpTaxRulesetReview.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, rulesetVersion: rules.version, rulesetHash: rules.hash, reviewOutcome, opinionRef, reviewedByUserId: ctx.userId as string,
            },
            select: reviewSelect,
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_RULES_REVIEWED', entityType: 'ErpTaxRulesetReview', entityId: row.id,
            detailsJson: { category: 'custom', event: 'erp_tax_rules_reviewed', bookId: book.id, service: code, rulesetVersion: rules.version, rulesetHash: rules.hash, reviewOutcome },
        });
        return { ...row, replayed: false };
    });
}

// ─── Reads ────────────────────────────────────────────────────────────────

export function mayReadFilingFiles(ctx: RequestContext): boolean {
    return isErpPerson(ctx) && (['accounting_manage', 'accounting_approve', 'filings_manage'] as const).some((k) => holdsErpKey(ctx, k));
}

export async function listErpFilingPackets(
    ctx: RequestContext, query: { bookId: string; service?: string; datasetKind?: string; periodLabel?: string; status?: string; cursor?: string; limit?: number },
) {
    await assertErp(ctx, 'view', 'ErpFilingPacket', query.bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpFilingPacket.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id,
                ...(query.service ? { filingService: oneOf(query.service, ERP_PACKET_SERVICES, 'service') } : {}),
                ...(query.datasetKind ? { datasetKind: query.datasetKind } : {}), ...(query.periodLabel ? { periodLabel: query.periodLabel } : {}),
                ...(query.status ? { packetStatus: oneOf(query.status, ERP_PACKET_STATUSES, 'status') } : {}),
            },
            orderBy: [{ periodLabel: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }], take: take + 1,
            select: {
                id: true, bookId: true, filingService: true, datasetKind: true, periodLabel: true, revision: true, packetStatus: true, settledOutcome: true, blockerCount: true,
                warningCount: true, amendsPacketId: true, amendmentBasis: true, approvedAt: true, approvedAlone: true, createdAt: true, version: true,
            },
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take).map((r) => ({ ...r, deadline: filingDeadline(r.filingService as ErpPacketService, r.periodLabel) }));
        return { rows: page, nextCursor: rows.length > take ? page[page.length - 1].id : null, can: { prepare: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') && ERP_TAX_PACKAGES_ACTIVE } };
    });
}

export async function getErpFilingPacket(ctx: RequestContext, packetId: string, now = new Date()) {
    await assertErp(ctx, 'view', 'ErpFilingPacket', packetId);
    return runInTenantContext(ctx, async (db) => {
        const p = await readFilingPacketInTx(db, ctx, packetId);
        const service = p.filingService as ErpPacketService;
        const [revisions, filing, attempts] = [
            await db.erpFilingPacket.findMany({
                where: { tenantId: ctx.tenantId, bookId: p.bookId, filingService: p.filingService, periodLabel: p.periodLabel }, orderBy: { revision: 'desc' }, take: 50,
                select: { id: true, revision: true, packetStatus: true, settledOutcome: true, amendmentBasis: true, contentHash: true, createdAt: true },
            }),
            await db.erpFilingObligation.findFirst({
                where: { tenantId: ctx.tenantId, bookId: p.bookId, service, periodLabel: p.periodLabel }, select: { id: true, status: true, deadline: true, version: true },
            }),
            await db.erpFilingAttempt.findMany({
                where: { tenantId: ctx.tenantId, packetId: p.id }, orderBy: { attemptNo: 'desc' }, take: 50,
                select: { id: true, attemptNo: true, attemptStatus: true, ownerUserId: true, incomingNumber: true, settledAt: true, correctionDueDay: true, version: true },
            }),
        ];
        const manages = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage');
        const approves = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
        const files = isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage');
        const draft = p.packetStatus === 'DRAFT' || p.packetStatus === 'PENDING_APPROVAL';
        const live = draft || (p.packetStatus === 'APPROVED' && !p.settledOutcome);
        const current = live ? await filingPacketIsCurrentInTx(db, ctx, p) : true;
        const refusal = live ? await refusalToAdvance(db, ctx, p, now) : null;
        const ready = draft && current && ERP_TAX_PACKAGES_ACTIVE && refusal === null;
        const own = workedOn(p, ctx.userId);
        const separate = own && !(await filingOnePersonAllowedInTx(db, ctx, p.bookId));
        // What came after the authority's last decision and was closed again leaves that decision to be corrected.
        const lastDecided = revisions.find((r) => r.settledOutcome !== null);
        const underWay = revisions.some((r) => r.settledOutcome === null && (OPEN_PACKET_STATUSES as readonly string[]).includes(r.packetStatus));
        const attemptOpen = attempts.some((a) => (OPEN_ATTEMPT_STATUSES as readonly string[]).includes(a.attemptStatus));
        const handoff = packetServiceOf(p.filingService).handoffRefusal(p.periodLabel);
        const accepted = p.settledOutcome === 'ACCEPTED' ? await acceptedMonthlyFilesInTx(db, ctx.tenantId, p.bookId, [p.periodLabel]) : [];
        return {
            packet: filingPacketView(p), own, revisions, filing, attempts, current,
            /** НАП holds this file for the month, and something was posted after it was prepared. */
            changedSinceFiled: accepted.some((f) => f.id === p.id && f.booksChanged), deadline: filingDeadline(service, p.periodLabel),
            stopped: refusal ? (refusal.details as { reason?: string } | undefined)?.reason ?? null : null,
            handoffStopped: ERP_FILING_DISPATCH_ACTIVE ? handoff?.reason ?? null : 'ERP_FILING_DISPATCH_PAUSED',
            can: {
                continueBuild: manages && p.packetStatus === 'BUILDING' && ERP_TAX_PACKAGES_ACTIVE, submit: manages && p.packetStatus === 'DRAFT' && ready,
                approve: approves && !separate && p.packetStatus === 'PENDING_APPROVAL' && ready, returnToPreparer: approves && p.packetStatus === 'PENDING_APPROVAL',
                withdraw: !attemptOpen && !p.settledOutcome && ((manages && (draft || p.packetStatus === 'BUILDING')) || (manages && approves && p.packetStatus === 'APPROVED')),
                prepareAttempt: files && p.packetStatus === 'APPROVED' && !p.settledOutcome && !attemptOpen && current && refusal === null && p.amendmentBasis !== 'WRITTEN_NOTICE',
                correct: manages && ERP_TAX_PACKAGES_ACTIVE && lastDecided?.id === p.id && !underWay, downloadFiles: mayReadFilingFiles(ctx) && p.packetStatus !== 'BUILDING',
            },
        };
    });
}

/** One file's exact bytes, joined from its pieces and checked against the hashes the packet froze. */
export async function readErpFilingFile(ctx: RequestContext, packetId: string, kind: string) {
    await assertErp(ctx, 'view', 'ErpFilingPacket', packetId);
    if (!mayReadFilingFiles(ctx)) {
        await recordErpDenial(ctx, 'ErpFilingPacket', packetId, 'ERP_FILING_FILES_RESTRICTED');
        throw forbidden('The files name people and accounts. Only people who prepare, approve or file them read them.', { reason: 'ERP_FILING_FILES_RESTRICTED' });
    }
    const partKind: ErpPacketPartKind = oneOf(kind, ERP_PACKET_PART_KINDS, 'partKind');
    return runInTenantContext(ctx, async (db) => {
        const p = await readFilingPacketInTx(db, ctx, packetId);
        if (p.packetStatus === 'BUILDING' || !p.contentHash) throw new ConflictError('The packet is still being written.', { reason: 'ERP_FILING_PACKET_STATE', packetStatus: p.packetStatus });
        const book = await readTaxBook(db, ctx, p.bookId);
        const parts = await db.erpFilingPacketPart.findMany({
            where: { tenantId: ctx.tenantId, packetId: p.id, partKind }, orderBy: { partNo: 'asc' }, take: 2_000, select: { partNo: true, partSha256: true, filingPartBase64: true },
        });
        if (parts.length === 0) throw notFound('Filing file not found.');
        const pieces = parts.map((x) => ({ ...x, bytes: Buffer.from(x.filingPartBase64, 'base64') }));
        const contentHash = contentHashOf({
            contract: ERP_FILING_PACKET_CONTRACT, service: p.filingService, periodLabel: p.periodLabel, content: p.contentJson,
            parts: p.parts.map((x) => ({ partKind: x.partKind, partNo: x.partNo, partSha256: x.partSha256 })),
        });
        if (contentHash !== p.contentHash || pieces.some((x, i) => x.partNo !== i + 1 || sha256Hex(x.bytes) !== x.partSha256)) {
            throw new ConflictError('The stored file is not the one the packet froze. Do not file it.', { reason: 'ERP_FILING_FILE_ALTERED' });
        }
        const bytes = Buffer.concat(pieces.map((x) => x.bytes));
        const sha256 = sha256Hex(bytes);
        await assertErpEffectsOpenInTx(db, ctx, { bookId: p.bookId, domain: 'FILINGS', act: 'SEND' });
        await logEvent(db, ctx, {
            action: 'ERP_FILING_FILE_DOWNLOADED', entityType: 'ErpFilingPacket', entityId: p.id, detailsJson: auditDetails('erp_filing_file_downloaded', p, { partKind, sha256 }),
        });
        return { bytes, sha256, ...serviceOf(p).fileOf(book, p.periodLabel, partKind) };
    });
}
