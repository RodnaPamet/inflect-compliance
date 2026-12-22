/**
 * What became of an attempt, as a person read it (Inflect Business P24).
 *
 * An incoming number says the file arrived and nothing more. Only the
 * authority's decision settles it: for declaration 1 record by record when the
 * notice names them, and never by guessing. A file refused as a whole says
 * nothing about one person's record, so none is marked. What was accepted
 * keeps the number it was first accepted under for good.
 *
 * All of this stays open while handing off is switched off, because a
 * recovery needs it. Nothing here touches a payment.
 */
import { createHash } from 'node:crypto';
import type { PrismaTx } from '@/lib/db-context';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, ConflictError, notFound } from '@/lib/errors/types';
import { dayAsDate } from '@/lib/erp/books';
import { DECLARATION_ADAPTERS, NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/declarations/adapters';
import { DECIDED_ATTEMPTS, type AttemptService, type AttemptStatus, type DeclarationOutcome } from '@/lib/erp/declarations/contract';
import { refileDueOn } from '@/lib/erp/declarations/deadlines';
import { effectiveAttemptStatus, notSentCodesFor } from '@/lib/erp/filing/attempt-rules';
import { isErpRecordId } from '../../policy';
import { cleanTaxRef, sofiaDay } from '../../tax-support';
import { settleCertificateInTx, type SettledCertificate } from '../benefits/settle';
import { assertNotOwnRecord } from '../own';
import { PAY_RUN_TX } from '../payroll/runs';
import { invalidField, requireOneOf } from '../payroll/setup';
import { actorId } from '../records';
import {
    assertMayFile, assertStep, assertVersion, attemptCommand, attemptReplayedInTx, attemptView, authorityOf, cleanMoment, lockAttemptInTx, readAttemptInTx, signedFileRecordedInTx, writeStepInTx,
    type AttemptCommand, type AttemptRow, type AttemptView,
} from './attempt-support';
import { auditDeclaration, monthOf, readDeclarationInTx } from './declarations';
import { asDeclarationRefusal, cleanSha256 } from './guards';

export const DECLARATION_ACQUISITIONS = ['PORTAL', 'EMAIL_NOTICE', 'PAPER'] as const;
export type DeclarationAcquisition = (typeof DECLARATION_ACQUISITIONS)[number];
export type StepAnswer = AttemptView & { readonly replayed: boolean };

/** The person answering for a step: allowed for this authority, and for НОИ never about themselves. */
async function assertMayRecord(ctx: RequestContext, attemptId: string): Promise<void> {
    const peek = await runInTenantReadContext(ctx, async (db) => (isErpRecordId(attemptId)
        ? db.erpDeclarationAttempt.findFirst({ where: { id: attemptId, tenantId: ctx.tenantId }, select: { attemptService: true, certificateId: true } }) : null));
    await assertMayFile(ctx, authorityOf(peek?.attemptService ?? 'NAP'), 'ErpDeclarationAttempt', attemptId);
    if (peek?.certificateId) await assertNotOwnRecord(ctx, 'certificate', peek.certificateId);
}

/** Take one step a person reports, once: the same command again answers with the attempt as it is. */
async function record(
    ctx: RequestContext, attemptId: string, expectedVersion: number, command: AttemptCommand, now: Date, step: (db: PrismaTx, a: AttemptRow) => Promise<AttemptRow>,
    already?: (a: AttemptRow) => boolean,
): Promise<StepAnswer> {
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const a = await lockAttemptInTx(db, ctx, attemptId);
        if ((await attemptReplayedInTx(db, ctx, a.id, command)) || already?.(a)) return { ...attemptView(a, now), replayed: true };
        assertVersion(a, expectedVersion, now);
        return { ...attemptView(await step(db, a), now), replayed: false };
    }, PAY_RUN_TX));
}

const evidence = (field: string) => badRequest('Keep what shows this, and give its hash.', { reason: 'ERP_DECLARATION_EVIDENCE_REQUIRED', field });

/** The file could not be signed, so nothing was sent. Once handed off, that takes evidence. */
export async function recordSigningRefusal(ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: string; evidenceSha256?: string; commandId: string }, now = new Date()): Promise<StepAnswer> {
    await assertMayRecord(ctx, attemptId);
    const code = requireOneOf(input.code, SIGNING_REFUSED_CODES, 'code');
    const noticeSha256 = cleanSha256(input.evidenceSha256, 'evidenceSha256');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'SIGNING_REFUSED', expectedVersion: input.expectedVersion, code, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertStep(a, 'SIGNING_REFUSED');
        if (effectiveAttemptStatus(a, now) === 'UNKNOWN') throw new ConflictError('It is not certain whether this was sent. Look in the portal first.', { reason: 'ERP_DECLARATION_ATTEMPT_UNCERTAIN' });
        const handedOff = a.attemptStatus === 'DISPATCHING';
        if (handedOff && (await signedFileRecordedInTx(db, ctx, a.id))) {
            throw new ConflictError('A signed file was recorded at the handoff, so signing was not refused. Say what became of the file.', { reason: 'ERP_DECLARATION_SIGNED_FILE_RECORDED' });
        }
        if (handedOff && !noticeSha256) throw evidence('evidenceSha256');
        return writeStepInTx(db, ctx, a, command, { kind: 'SIGNING_REFUSED', occurredAt: now, acquisition: handedOff ? 'PORTAL' : 'INFLECT', codes: [code], noticeSha256, data: { settledAt: now } });
    });
}

/** Nobody can say whether the file arrived. The attempt waits for a look in the portal and is never repeated. */
export async function recordUncertain(ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: string; commandId: string }, now = new Date()): Promise<StepAnswer> {
    await assertMayRecord(ctx, attemptId);
    const code = requireOneOf(input.code, UNCERTAIN_CODES, 'code');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'UNCERTAIN', expectedVersion: input.expectedVersion, code });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertStep(a, 'UNCERTAIN');
        return writeStepInTx(db, ctx, a, command, { kind: 'UNCERTAIN', occurredAt: now, acquisition: 'PORTAL', codes: [code] });
    });
}

/** Close an attempt that reached nobody, so it can be tried again. After a doubt only the portal's own list proves it. */
export async function recordNotSent(ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: string; evidenceSha256?: string; commandId: string }, now = new Date()): Promise<StepAnswer> {
    await assertMayRecord(ctx, attemptId);
    const code = requireOneOf(input.code, NOT_SENT_CODES, 'code');
    const noticeSha256 = cleanSha256(input.evidenceSha256, 'evidenceSha256');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'NOT_SENT', expectedVersion: input.expectedVersion, code, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertStep(a, 'NOT_SENT');
        const allowed = notSentCodesFor(effectiveAttemptStatus(a, now));
        if (!allowed.includes(code)) throw new ConflictError('This does not show that nothing was sent.', { reason: 'ERP_DECLARATION_NOT_SENT_CODE', allowed });
        if (a.attemptStatus !== 'READY' && !noticeSha256) throw evidence('evidenceSha256');
        return writeStepInTx(db, ctx, a, command, { kind: 'NOT_SENT', occurredAt: now, acquisition: a.attemptStatus === 'READY' ? 'INFLECT' : 'PORTAL', codes: [code], noticeSha256, data: { settledAt: now } });
    });
}

export interface ReceiptInput {
    readonly expectedVersion: number;
    readonly incomingNumber: string;
    readonly receivedAt: string;
    readonly acquisition: string;
    readonly noticeSha256?: string;
    readonly commandId: string;
}

/** Record the incoming number. A receipt is not an acceptance. The same receipt again changes nothing. */
export async function recordReceipt(ctx: RequestContext, attemptId: string, input: ReceiptInput, now = new Date()): Promise<StepAnswer> {
    await assertMayRecord(ctx, attemptId);
    const acquisition = requireOneOf(input.acquisition, DECLARATION_ACQUISITIONS, 'acquisition');
    const incomingNumber = cleanTaxRef(input.incomingNumber, 'incomingNumber');
    const noticeSha256 = cleanSha256(input.noticeSha256, 'noticeSha256');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'RECEIPT', expectedVersion: input.expectedVersion, incomingNumber, receivedAt: input.receivedAt, acquisition, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        const other = await db.erpDeclarationAttempt.findFirst({ where: { tenantId: ctx.tenantId, attemptService: a.attemptService, incomingNumber, id: { not: a.id } }, select: { id: true } });
        if (other) throw new ConflictError('Another filing has this incoming number.', { reason: 'ERP_DECLARATION_NUMBER_USED', attemptId: other.id });
        assertStep(a, 'RECEIPT');
        const receivedAt = cleanMoment(input.receivedAt, a.dispatchedAt, now, 'receivedAt');
        return writeStepInTx(db, ctx, a, command, { kind: 'RECEIPT', occurredAt: receivedAt, acquisition, incomingNumber, noticeSha256, data: { incomingNumber, receivedAt } });
    }, (a) => a.incomingNumber === incomingNumber);
}

/** Take a wrongly recorded number off an attempt. What happened to the file is then unknown again. */
export async function withdrawReceipt(ctx: RequestContext, attemptId: string, input: { expectedVersion: number; code: string; acquisition: string; evidenceSha256: string; commandId: string }, now = new Date()): Promise<StepAnswer> {
    await assertMayRecord(ctx, attemptId);
    const code = requireOneOf(input.code, RECEIPT_WITHDRAWN_CODES, 'code');
    const acquisition = requireOneOf(input.acquisition, DECLARATION_ACQUISITIONS, 'acquisition');
    const noticeSha256 = cleanSha256(input.evidenceSha256, 'evidenceSha256');
    if (!noticeSha256) throw evidence('evidenceSha256');
    const command = attemptCommand(ctx, input.commandId, { attemptId, step: 'RECEIPT_WITHDRAWN', expectedVersion: input.expectedVersion, code, acquisition, noticeSha256 });
    return record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        assertStep(a, 'RECEIPT_WITHDRAWN');
        return writeStepInTx(db, ctx, a, command, {
            kind: 'RECEIPT_WITHDRAWN', occurredAt: now, acquisition, codes: [code], incomingNumber: a.incomingNumber, noticeSha256, data: { incomingNumber: null, receivedAt: null },
        });
    });
}

export interface DecisionInput {
    readonly expectedVersion: number;
    readonly outcome: DeclarationOutcome;
    readonly decidedAt: string;
    readonly acquisition: string;
    /** The notice the decision was read in: its own hash, or that of a protocol already kept. */
    readonly noticeSha256: string;
    /** The authority's codes: at least one for a refusal of the whole, none for an acceptance. */
    readonly codes?: readonly string[];
    /** Every record's own result, when some were taken and some refused. */
    readonly records?: ReadonlyArray<{ readonly recordId: string; readonly outcome: 'ACCEPTED' | 'REJECTED'; readonly codes?: readonly string[] }>;
    readonly commandId: string;
}

const CODES_MAX = 50;
/** A run of digits long enough to be somebody's personal number is never kept as a code. */
const LONG_NUMBER = /\d{7}/;
function cleanCodes(service: AttemptService, codes: readonly string[] | undefined, field: string): string[] {
    const clean = [...new Set((codes ?? []).map((c) => cleanTaxRef(c, field)))].sort();
    if (clean.length > CODES_MAX || clean.some((c) => LONG_NUMBER.test(c) || !DECLARATION_ADAPTERS[service].outcomeCode.test(c))) {
        throw badRequest('Write the notice\'s error codes only, never a person\'s number.', invalidField(field));
    }
    return clean;
}

export interface DecisionAnswer extends StepAnswer {
    /** The certificate НОИ answered, and what is filed next for it. */
    readonly certificate: SettledCertificate | null;
}

/** Record what the authority decided. It settles this attempt and what it filed, and nothing else. */
export async function recordDecision(ctx: RequestContext, attemptId: string, input: DecisionInput, now = new Date()): Promise<DecisionAnswer> {
    await assertMayRecord(ctx, attemptId);
    const outcome = requireOneOf(input.outcome, DECIDED_ATTEMPTS, 'outcome');
    const acquisition = requireOneOf(input.acquisition, DECLARATION_ACQUISITIONS, 'acquisition');
    const noticeSha256 = cleanSha256(input.noticeSha256, 'noticeSha256');
    if (!noticeSha256) throw evidence('noticeSha256');
    const given = [...(input.records ?? [])].sort((a, b) => a.recordId.localeCompare(b.recordId));
    const command = attemptCommand(ctx, input.commandId, {
        attemptId, step: 'DECISION', expectedVersion: input.expectedVersion, outcome, decidedAt: input.decidedAt, acquisition, noticeSha256, codes: input.codes ?? [], records: given,
    });
    let certificate: SettledCertificate | null = null;
    const answer = await record(ctx, attemptId, input.expectedVersion, command, now, async (db, a) => {
        const service = a.attemptService as AttemptService;
        const codes = cleanCodes(service, input.codes, 'codes');
        if (outcome === 'REJECTED' ? codes.length === 0 : codes.length > 0) throw badRequest('A refusal names at least one error code, and an acceptance none.', invalidField('codes'));
        if (outcome === 'PARTLY_ACCEPTED' && !DECLARATION_ADAPTERS[service].partial) throw badRequest('This service takes or refuses a file as a whole.', invalidField('outcome'));
        if (outcome !== 'PARTLY_ACCEPTED' && given.length > 0) throw badRequest('Name single records only when some were taken and some refused.', invalidField('records'));
        if (outcome !== 'REJECTED' && a.attemptStatus !== 'RECEIVED') {
            throw new ConflictError('Record the incoming number before the decision.', { reason: 'ERP_DECLARATION_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
        }
        assertStep(a, outcome);
        const decidedAt = cleanMoment(input.decidedAt, a.receivedAt ?? a.dispatchedAt, now, 'decidedAt');
        const refile = outcome === 'ACCEPTED' ? null : refileDueOn(sofiaDay(decidedAt));
        const row = await writeStepInTx(db, ctx, a, command, {
            kind: outcome, occurredAt: decidedAt, acquisition, incomingNumber: a.incomingNumber, noticeSha256, codes, data: { settledAt: decidedAt, refileDueDay: refile ? dayAsDate(refile) : null },
        });
        if (row.certificateId) {
            certificate = await settleCertificateInTx(db, ctx, row.certificateId, { outcome: outcome === 'ACCEPTED' ? 'ACCEPTED' : 'REJECTED', codes, incomingNumber: row.incomingNumber, decidedAt });
        } else {
            await settleContentInTx(db, ctx, row, outcome, codes, given, decidedAt);
            await settleDeclarationInTx(db, ctx, row.declarationId as string, now);
        }
        return row;
    });
    return { ...answer, certificate };
}

/** Write each record's or column's own result, from what the notice says of it. */
async function settleContentInTx(db: PrismaTx, ctx: RequestContext, a: AttemptRow, outcome: DeclarationOutcome, codes: readonly string[], given: NonNullable<DecisionInput['records']>, decidedAt: Date): Promise<void> {
    const where = { tenantId: ctx.tenantId, declarationId: a.declarationId as string };
    const accepted = { acceptedReference: a.incomingNumber, resultAt: decidedAt, resultCodes: [] };
    if (a.attemptService === 'NAP_D6') {
        await db.erpDeclarationColumn.updateMany({
            where: { ...where, columnResult: 'PENDING' }, data: outcome === 'ACCEPTED' ? { ...accepted, columnResult: 'ACCEPTED' } : { columnResult: 'REJECTED', resultAt: decidedAt, resultCodes: [...codes] },
        });
        return;
    }
    // Refused as a whole: nobody was told anything about one person's record.
    if (outcome === 'REJECTED') return;
    if (outcome === 'ACCEPTED') {
        await db.erpDeclarationRecord.updateMany({ where: { ...where, recordResult: 'PENDING' }, data: { ...accepted, recordResult: 'ACCEPTED' } });
        return;
    }
    const held = await db.erpDeclarationRecord.findMany({ where, select: { id: true }, orderBy: { recordPosition: 'asc' }, take: 20_000 });
    const named = new Map(given.map((g) => [g.recordId, g]));
    const taken = given.filter((g) => g.outcome === 'ACCEPTED').length;
    if (named.size !== given.length || named.size !== held.length || held.some((h) => !named.has(h.id)) || taken === 0 || taken === given.length) {
        throw badRequest('Give every record its own result, with at least one taken and one refused.', { reason: 'ERP_DECLARATION_RECORD_RESULTS', field: 'records' });
    }
    await db.erpDeclarationRecord.updateMany({ where: { ...where, id: { in: given.filter((g) => g.outcome === 'ACCEPTED').map((g) => g.recordId) } }, data: { ...accepted, recordResult: 'ACCEPTED' } });
    for (const g of given.filter((x) => x.outcome === 'REJECTED')) {
        const own = cleanCodes('NAP_D1', g.codes, 'records');
        if (own.length === 0) throw badRequest('Say which codes each refused record came back with.', { reason: 'ERP_DECLARATION_RECORD_RESULTS', field: 'records' });
        await db.erpDeclarationRecord.updateMany({ where: { ...where, id: g.recordId }, data: { recordResult: 'REJECTED', resultAt: decidedAt, resultCodes: own } });
    }
}

/** A declaration is settled once every form it holds is decided. Until then one answered form waits for the other. */
async function settleDeclarationInTx(db: PrismaTx, ctx: RequestContext, declarationId: string, now: Date): Promise<void> {
    const d = await readDeclarationInTx(db, ctx, declarationId);
    const attempts = await db.erpDeclarationAttempt.findMany({
        where: { tenantId: ctx.tenantId, declarationId }, orderBy: { attemptNo: 'desc' }, distinct: ['attemptService'], select: { attemptStatus: true }, take: 2,
    });
    const statuses = attempts.map((a) => a.attemptStatus as AttemptStatus);
    const forms = (d.recordCount > 0 ? 1 : 0) + (d.columnCount > 0 ? 1 : 0);
    if (statuses.length !== forms || !statuses.every((s) => (DECIDED_ATTEMPTS as readonly string[]).includes(s))) return;
    const outcome: DeclarationOutcome = statuses.every((s) => s === 'ACCEPTED') ? 'ACCEPTED' : statuses.every((s) => s === 'REJECTED') ? 'REJECTED' : 'PARTLY_ACCEPTED';
    await db.erpDeclaration.update({ where: { id: d.id, version: d.version }, data: { settledOutcome: outcome, settledAt: now, version: d.version + 1 }, select: { id: true } });
    await auditDeclaration(db, ctx, 'SETTLED', d.id, monthOf(d), { outcome });
}

// ─── What came back, kept as it came ──────────────────────────────────────

const PROTOCOL_MAX_BYTES = 2 * 1024 * 1024;
export const PROTOCOL_MEDIA_TYPES = ['application/pdf', 'application/xml', 'text/plain', 'text/html'] as const;
export type ProtocolMediaType = (typeof PROTOCOL_MEDIA_TYPES)[number];

/** Keep a returned protocol, byte for byte and encrypted. The same one twice is one. */
export async function keepProtocol(ctx: RequestContext, attemptId: string, input: { readonly contentBase64: string; readonly mediaType: string }): Promise<{ readonly id: string; readonly sha256: string; readonly replayed: boolean }> {
    await assertMayRecord(ctx, attemptId);
    const mediaType = requireOneOf(input.mediaType, PROTOCOL_MEDIA_TYPES, 'mediaType');
    const bytes = Buffer.from(input.contentBase64, 'base64');
    if (bytes.length === 0 || bytes.length > PROTOCOL_MAX_BYTES || bytes.toString('base64').replace(/=+$/, '') !== input.contentBase64.replace(/=+$/, '')) {
        throw badRequest('A protocol is a file of at most 2 MB.', invalidField('contentBase64'));
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return asDeclarationRefusal(() => runInTenantContext(ctx, async (db) => {
        const a = await lockAttemptInTx(db, ctx, attemptId);
        const before = a.protocols.find((p) => p.protocolSha256 === sha256);
        if (before) return { id: before.id, sha256, replayed: true };
        if (!a.dispatchedAt) throw new ConflictError('Nothing was handed off yet, so nothing can have come back.', { reason: 'ERP_DECLARATION_ATTEMPT_STATE', attemptStatus: a.attemptStatus });
        const { id } = await db.erpDeclarationProtocol.create({
            data: { tenantId: ctx.tenantId, attemptId: a.id, protocolSha256: sha256, protocolMediaType: mediaType, byteLength: bytes.length, protocolBase64: bytes.toString('base64'), recordedByUserId: actorId(ctx) },
            select: { id: true },
        });
        await logEvent(db, ctx, {
            action: 'ERP_DECLARATION_PROTOCOL_KEPT', entityType: 'ErpDeclarationAttempt', entityId: a.id,
            detailsJson: { category: 'custom', event: 'erp_declaration_protocol_kept', protocolId: id, sha256, byteLength: bytes.length },
        });
        return { id, sha256, replayed: false };
    }));
}

/** Read a kept protocol. It repeats people's figures, so it asks what its filing asks, and the read is recorded. */
export async function readProtocol(ctx: RequestContext, attemptId: string, protocolId: string): Promise<{ readonly bytes: Buffer; readonly mediaType: ProtocolMediaType; readonly filename: string }> {
    await assertMayRecord(ctx, attemptId);
    return runInTenantContext(ctx, async (db) => {
        const a = await readAttemptInTx(db, ctx, attemptId);
        const row = isErpRecordId(protocolId)
            ? await db.erpDeclarationProtocol.findFirst({ where: { id: protocolId, attemptId: a.id, tenantId: ctx.tenantId }, select: { protocolBase64: true, protocolMediaType: true, protocolSha256: true } }) : null;
        if (!row) throw notFound('Protocol not found.', { reason: 'ERP_HR_NOT_FOUND' });
        const bytes = Buffer.from(row.protocolBase64, 'base64');
        if (createHash('sha256').update(bytes).digest('hex') !== row.protocolSha256) throw new ConflictError('This protocol is not the one that was kept.', { reason: 'ERP_DECLARATION_PROTOCOL_ALTERED' });
        await logEvent(db, ctx, {
            action: 'ERP_DECLARATION_PROTOCOL_READ', entityType: 'ErpDeclarationAttempt', entityId: a.id,
            detailsJson: { category: 'access', event: 'erp_declaration_protocol_read', protocolId },
        });
        const extension = { 'application/pdf': 'pdf', 'application/xml': 'xml', 'text/plain': 'txt', 'text/html': 'html' }[row.protocolMediaType as ProtocolMediaType];
        return { bytes, mediaType: row.protocolMediaType as ProtocolMediaType, filename: `protocol-${row.protocolSha256.slice(0, 12)}.${extension}` };
    });
}

