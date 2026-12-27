/**
 * Whether a book owes corporate tax returns or SAF-T files, as people decided
 * it (Inflect Business P19).
 *
 * The rules propose and people decide: one person states the position on the
 * facts and a document, and another approves it. The document stays where it
 * is kept; only its reference and its SHA-256 are written here. Nothing is
 * prepared or filed for a period nobody decided, and a decision is never
 * edited: a new one with a later revision takes its place from its first day.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { dateAsDay, dayAsDate, isCalendarDay } from '@/lib/erp/books';
import { contentHashOf } from '@/lib/erp/vat/hash';
import { ERP_PACKET_SERVICES, ERP_SCOPE_DECISIONS, filingPeriodBounds, OPEN_ATTEMPT_STATUSES, OPEN_PACKET_STATUSES, type ErpPacketService, type ErpScopeDecision } from '@/lib/erp/filing/contract';
import {
    ERP_COMPANY_SIZES, ERP_SAFT_EXEMPT_KINDS, ERP_SCOPE_BASIS_CODES, FILING_SCOPE_RULES, positionFollowsRules, proposeFilingScope, SCOPE_FACT_MAX_MINOR, type FilingScopeFacts, type ScopePosition,
} from '@/lib/erp/filing/scope-rules';
import { assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial } from '../policy';
import { asJson, cleanTaxRef, lockTaxBook, oneOf, readTaxBook } from '../tax-support';
import { cleanFilingPeriod, filingOnePersonAllowedInTx, scopeInForceInTx } from './support';

export const FILING_SCOPE_RULES_HASH = contentHashOf(FILING_SCOPE_RULES);
const MAX_YEARS = 12;

const scopeSelect = {
    id: true, bookId: true, filingService: true, revision: true, scopeDecision: true, effectiveFrom: true, effectiveTo: true, basisCode: true, scopeFactsJson: true, proofRef: true,
    proofSha256: true, rulesetVersion: true, rulesetHash: true, scopeStatus: true, statedByUserId: true, decidedByUserId: true, decidedAt: true, approvedAlone: true, commandHash: true,
    version: true, createdAt: true,
} satisfies Prisma.ErpFilingScopeSelect;
type ScopeRow = Prisma.ErpFilingScopeGetPayload<{ select: typeof scopeSelect }>;

function scopeView(s: ScopeRow) {
    const { commandHash: _commandHash, scopeFactsJson, ...row } = s;
    return { ...row, effectiveFrom: dateAsDay(s.effectiveFrom), effectiveTo: s.effectiveTo ? dateAsDay(s.effectiveTo) : null, stated: scopeFactsJson };
}

function auditDetails(event: string, s: ScopeRow): AuditEventDetails {
    return {
        category: 'custom', event, bookId: s.bookId, service: s.filingService, revision: s.revision, scopeDecision: s.scopeDecision, basisCode: s.basisCode,
        effectiveFrom: dateAsDay(s.effectiveFrom), effectiveTo: s.effectiveTo ? dateAsDay(s.effectiveTo) : null, scopeStatus: s.scopeStatus,
    };
}

const invalid = (field: string) => badRequest('A stated fact is missing or out of range.', { reason: 'ERP_FIELD_INVALID', field });
const isYear = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 2000 && (v as number) <= 2100;
const isMoney = (v: unknown): v is number | null => v === null || (Number.isSafeInteger(v) && (v as number) >= 0 && (v as number) <= SCOPE_FACT_MAX_MINOR);

/** The facts as stored: known members only, in one order, so two statements of the same facts are the same. */
function cleanFacts(facts: FilingScopeFacts): FilingScopeFacts {
    if (!Array.isArray(facts.years) || facts.years.length > MAX_YEARS || !facts.years.every((y) => isYear(y.year)) || new Set(facts.years.map((y) => y.year)).size !== facts.years.length) throw invalid('years');
    if (facts.service === 'CIT_ANNUAL_RETURN') {
        return {
            service: 'CIT_ANNUAL_RETURN',
            years: facts.years.map((y) => ({ year: y.year, hadActivity: y.hadActivity === true, taxDue: y.taxDue === true })).sort((a, b) => a.year - b.year),
        };
    }
    if (facts.foundedYear !== null && !(Number.isInteger(facts.foundedYear) && facts.foundedYear >= 1850 && facts.foundedYear <= 2100)) throw invalid('foundedYear');
    if (facts.leftScopeOn !== null && !isCalendarDay(facts.leftScopeOn)) throw invalid('leftScopeOn');
    return {
        service: 'SAF_T', foundedYear: facts.foundedYear, vatRegistered: facts.vatRegistered === true, leftScopeOn: facts.leftScopeOn,
        exemptKind: facts.exemptKind === null ? null : oneOf(facts.exemptKind, ERP_SAFT_EXEMPT_KINDS, 'exemptKind'),
        years: facts.years.map((y) => {
            if (!isMoney(y.netSalesMinor) || !isMoney(y.napReceiptsMinor)) throw invalid('years');
            return { year: y.year, size: oneOf(y.size, ERP_COMPANY_SIZES, 'years'), netSalesMinor: y.netSalesMinor, napReceiptsMinor: y.napReceiptsMinor };
        }).sort((a, b) => a.year - b.year),
    };
}

function cleanPosition(service: ErpPacketService, p: { scopeDecision: ErpScopeDecision; effectiveFrom: string; effectiveTo?: string | null; basisCode: string }): ScopePosition {
    const effectiveTo = p.effectiveTo ?? null;
    if (!isCalendarDay(p.effectiveFrom) || (effectiveTo !== null && (!isCalendarDay(effectiveTo) || effectiveTo < p.effectiveFrom))) {
        throw badRequest('A decision runs from a day to a later one, or stays open.', { reason: 'ERP_FIELD_INVALID', field: 'effectiveTo' });
    }
    return {
        scopeDecision: oneOf(p.scopeDecision, ERP_SCOPE_DECISIONS, 'scopeDecision'), effectiveFrom: p.effectiveFrom, effectiveTo,
        basisCode: oneOf(p.basisCode, ERP_SCOPE_BASIS_CODES[service] as readonly ScopePosition['basisCode'][], 'basisCode'),
    };
}

async function readScope(db: PrismaTx, ctx: RequestContext, positionId: string): Promise<ScopeRow> {
    if (!isErpRecordId(positionId)) throw notFound('Filing decision not found.');
    const row = await db.erpFilingScope.findFirst({ where: { id: positionId, tenantId: ctx.tenantId }, select: scopeSelect });
    if (!row) throw notFound('Filing decision not found.');
    return row;
}

export interface ErpFilingScopeInput {
    bookId: string;
    facts: FilingScopeFacts;
    scopeDecision: ErpScopeDecision;
    effectiveFrom: string;
    effectiveTo?: string | null;
    basisCode: string;
    proofRef: string;
    proofSha256: string;
    commandId: string;
}

/**
 * State a position for somebody else to approve. It has to follow from the
 * facts under the dated rules, unless an adviser's opinion is what it rests
 * on; the rules' own answer is kept beside it either way.
 */
export async function proposeErpFilingScope(ctx: RequestContext, input: ErpFilingScopeInput) {
    await assertErpPerson(ctx, 'filings_manage', 'ErpFilingScope', input.bookId);
    const commandId = assertErpCommandId(input.commandId);
    const service = oneOf(input.facts?.service, ERP_PACKET_SERVICES, 'service');
    const facts = cleanFacts(input.facts);
    const position = cleanPosition(service, input);
    const proofRef = cleanTaxRef(input.proofRef, 'proofRef');
    if (!/^[0-9a-f]{64}$/.test(input.proofSha256)) throw badRequest('A document\'s hash is 64 hexadecimal characters.', { reason: 'ERP_FIELD_INVALID', field: 'proofSha256' });
    const proposal = proposeFilingScope(facts);
    if (position.basisCode !== 'ADVISER_OPINION' && !positionFollowsRules(position, proposal)) {
        throw new ConflictError('The rules do not give this answer for these facts. Correct the facts, or rest the decision on an adviser\'s opinion.', {
            reason: 'ERP_FILING_SCOPE_NOT_PROPOSED', proposal,
        });
    }
    const commandHash = erpFingerprint({ bookId: input.bookId, facts, position, proofRef, proofSha256: input.proofSha256, by: ctx.userId });
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpFilingScope.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: scopeSelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for something else.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...scopeView(before), replayed: true };
        }
        const open = await db.erpFilingScope.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, filingService: service, scopeStatus: 'PROPOSED' }, select: { id: true } });
        if (open) throw new ConflictError('A decision about this filing already waits for approval.', { reason: 'ERP_FILING_SCOPE_PROPOSED', positionId: open.id });
        const last = await db.erpFilingScope.findFirst({ where: { tenantId: ctx.tenantId, bookId: book.id, filingService: service }, orderBy: { revision: 'desc' }, select: { revision: true } });
        const row = await db.erpFilingScope.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, filingService: service, revision: (last?.revision ?? 0) + 1, scopeDecision: position.scopeDecision,
                effectiveFrom: dayAsDate(position.effectiveFrom), effectiveTo: position.effectiveTo ? dayAsDate(position.effectiveTo) : null, basisCode: position.basisCode,
                scopeFactsJson: asJson({ facts, proposal }), proofRef, proofSha256: input.proofSha256, rulesetVersion: FILING_SCOPE_RULES.version, rulesetHash: FILING_SCOPE_RULES_HASH,
                scopeStatus: 'PROPOSED', statedByUserId: ctx.userId as string, commandId, commandHash,
            },
            select: scopeSelect,
        });
        await logEvent(db, ctx, { action: 'ERP_FILING_SCOPE_PROPOSED', entityType: 'ErpFilingScope', entityId: row.id, detailsJson: auditDetails('erp_filing_scope_proposed', row) });
        return { ...scopeView(row), replayed: false };
    });
}

/**
 * Work under way that a decision "not owed" would strand. It is withdrawn, or
 * its outcome recorded, before anybody decides that the filing is not owed.
 */
async function refuseWhileUnderWay(db: PrismaTx, ctx: RequestContext, s: ScopeRow): Promise<void> {
    const packets = await db.erpFilingPacket.findMany({
        where: { tenantId: ctx.tenantId, bookId: s.bookId, filingService: s.filingService, packetStatus: { in: [...OPEN_PACKET_STATUSES] }, settledOutcome: null },
        orderBy: { periodLabel: 'asc' }, take: 1_000,
        select: { id: true, periodLabel: true, attempts: { where: { attemptStatus: { in: [...OPEN_ATTEMPT_STATUSES] } }, take: 1, select: { id: true } } },
    });
    const from = dateAsDay(s.effectiveFrom);
    const to = s.effectiveTo ? dateAsDay(s.effectiveTo) : null;
    const covered = packets.filter((p) => { const day = filingPeriodBounds(p.periodLabel).startsOn; return day >= from && (to === null || day <= to); });
    const sent = covered.find((p) => p.attempts.length > 0);
    if (sent) {
        throw new ConflictError('An attempt to file one of these periods is not settled. Record what happened to it first.', {
            reason: 'ERP_FILING_ATTEMPT_OPEN', attemptId: sent.attempts[0].id, periodLabel: sent.periodLabel,
        });
    }
    if (covered[0]) {
        throw new ConflictError('A packet of one of these periods is under way. Withdraw it first.', { reason: 'ERP_FILING_PACKET_OPEN', packetId: covered[0].id, periodLabel: covered[0].periodLabel });
    }
}

/** Approve or decline a stated position. Whoever stated it approves it only where the owner allows one person. */
export async function decideErpFilingScope(ctx: RequestContext, positionId: string, input: { expectedVersion: number; outcome: 'APPROVED' | 'DECLINED' }, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpFilingScope', positionId);
    const outcome = oneOf(input.outcome, ['APPROVED', 'DECLINED'] as const, 'outcome');
    const done = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readScope(db, ctx, positionId)).bookId);
        const s = await readScope(db, ctx, positionId);
        if (s.scopeStatus === outcome && s.decidedByUserId === ctx.userId && s.version === input.expectedVersion + 1) return { ...scopeView(s), replayed: true };
        if (s.scopeStatus !== 'PROPOSED') throw new ConflictError('This was already decided.', { reason: 'ERP_FILING_SCOPE_DECIDED', scopeStatus: s.scopeStatus });
        const own = s.statedByUserId === ctx.userId;
        if (outcome === 'APPROVED' && own && !(await filingOnePersonAllowedInTx(db, ctx, s.bookId))) return null;
        if (s.version !== input.expectedVersion) throw erpStaleVersion('filing decision', scopeView(s));
        if (outcome === 'APPROVED') {
            if (s.rulesetHash !== FILING_SCOPE_RULES_HASH) {
                throw new ConflictError('The rules changed since this was stated. Decline it and state it again.', { reason: 'ERP_FILING_SCOPE_RULES_CHANGED' });
            }
            if (s.scopeDecision === 'OUT_OF_SCOPE') await refuseWhileUnderWay(db, ctx, s);
        }
        const row = await db.erpFilingScope.update({
            where: { id: s.id, version: s.version },
            data: { scopeStatus: outcome, decidedByUserId: ctx.userId, decidedAt: now, approvedAlone: outcome === 'APPROVED' && own, version: s.version + 1 }, select: scopeSelect,
        });
        await logEvent(db, ctx, {
            action: outcome === 'APPROVED' ? 'ERP_FILING_SCOPE_APPROVED' : 'ERP_FILING_SCOPE_DECLINED', entityType: 'ErpFilingScope', entityId: row.id,
            detailsJson: { ...auditDetails(outcome === 'APPROVED' ? 'erp_filing_scope_approved' : 'erp_filing_scope_declined', row), approvedAlone: row.approvedAlone },
        });
        return { ...scopeView(row), replayed: false };
    });
    if (!done) {
        await recordErpDenial(ctx, 'ErpFilingScope', positionId, 'ERP_FILING_SELF_APPROVAL');
        throw forbidden('Another person approves what you prepared or stated.', { reason: 'ERP_FILING_SELF_APPROVAL' });
    }
    return done;
}

/** Every decision of a book, newest first. */
export async function listErpFilingScopes(ctx: RequestContext, query: { bookId: string; service?: string; cursor?: string; limit?: number }) {
    await assertErp(ctx, 'view', 'ErpFilingScope', query.bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpFilingScope.findMany({
            where: { tenantId: ctx.tenantId, bookId: book.id, ...(query.service ? { filingService: oneOf(query.service, ERP_PACKET_SERVICES, 'service') } : {}) },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, select: scopeSelect,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const alone = await filingOnePersonAllowedInTx(db, ctx, book.id);
        const decides = isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_approve');
        const page = rows.slice(0, take).map((s) => ({
            ...scopeView(s),
            can: { approve: decides && s.scopeStatus === 'PROPOSED' && (alone || s.statedByUserId !== ctx.userId), decline: decides && s.scopeStatus === 'PROPOSED' },
        }));
        return {
            rows: page, nextCursor: rows.length > take ? page[page.length - 1].id : null, rules: { version: FILING_SCOPE_RULES.version, hash: FILING_SCOPE_RULES_HASH },
            can: { propose: isErpPerson(ctx) && holdsErpKey(ctx, 'filings_manage') },
        };
    });
}

/** What is in force for one period, or null while nobody decided. */
export async function getErpFilingScopeInForce(ctx: RequestContext, query: { bookId: string; service: ErpPacketService; periodLabel: string }) {
    await assertErp(ctx, 'view', 'ErpFilingScope', query.bookId);
    const service = oneOf(query.service, ERP_PACKET_SERVICES, 'service');
    const { periodLabel, datasetKind } = cleanFilingPeriod(service, query.periodLabel);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const inForce = await scopeInForceInTx(db, ctx, book.id, service, periodLabel);
        return { bookId: book.id, service, periodLabel, datasetKind, scope: inForce ? scopeView(await readScope(db, ctx, inForce.id)) : null };
    });
}
