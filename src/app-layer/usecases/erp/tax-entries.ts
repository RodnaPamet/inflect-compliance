/**
 * The VAT decision about a document (Inflect Business P17.1).
 *
 * A decision is written once and replaced, never rewritten. Leaving a
 * document out, and anything that touches a period already filed, waits for a
 * second person. That person says how a filed period is corrected: in the
 * period it was discovered, by replacing the files before the deadline, or by
 * a written notice. The filed package keeps its bytes either way.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent, type AuditEventDetails } from '@/app-layer/events/audit';
import { badRequest, ConflictError, forbidden, notFound } from '@/lib/errors/types';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { dateAsDay, dayAsDate, isCalendarDay, periodBounds, periodOfDay } from '@/lib/erp/books';
import {
    classifyDocument, ERP_TAX_BLOCK_CODES, takesProtocol, VOIDED_LINES, type Classified, type LineChoice,
} from '@/lib/erp/vat/classify';
import { viesNumberOfText } from '@/lib/erp/checks/vies-answer';
import { unencodable } from '@/lib/erp/vat/cp1251';
import { taxDeadline } from '@/lib/erp/vat/deadline';
import { contentHashOf } from '@/lib/erp/vat/hash';
import {
    taxLineProblems, type TaxCounterparty, type TaxEntryFacts, type TaxLine,
} from '@/lib/erp/vat/registers';
import {
    ERP_TAX_CORRECTIONS, ERP_TAX_DEDUCTIONS, ERP_TAX_EVIDENCE, ERP_TAX_EXCLUSIONS, ERP_TAX_REGISTERS, ERP_TAX_UNSUPPORTED, isBulgarianVat, taxCodeOn,
    type ErpTaxRuleset,
} from '@/lib/erp/vat/ruleset';
import {
    assertErp, assertErpCommandId, assertErpPerson, erpFingerprint, erpPageSize, erpStaleVersion, holdsErpKey, isErpPerson, isErpRecordId, recordErpDenial,
} from './policy';
import {
    asJson, cleanPeriodCode, cleanTaxRef, frozenPackagesInTx, invalidateDraftsInTx, lockTaxBook, oneOf, readTaxBook, rulesOfPeriod, sofiaDay,
} from './tax-support';
import { onePersonAllowedInTx } from './tax-approver';
import { readTaxSourceInTx, type TaxDocumentKind, type TaxSource } from './tax-sources';
import { vatStandingInTx, type ErpVatStanding } from './vat-checks';

const LIVE = ['INCLUDED', 'BLOCKED', 'EXCLUDED'];
const DEFAULT_SUBJECT = 'Стоки и услуги';
const SUBJECT_MAX = 30;

export interface ErpTaxLineInput {
    lineNo: number;
    taxCode: string;
    deduction?: 'FULL' | 'PARTIAL' | 'NONE' | null;
}

export interface ErpTaxManualInput {
    register: 'SALES' | 'PURCHASES';
    documentCode: string;
    documentNumber: string;
    documentDay: string;
    taxPointDay: string;
    counterparty: { vatNumber?: string | null; companyNumber?: string | null; legalName: string; countryCode: string };
    lines: { taxCode: string; baseMinor: number; vatMinor: number; deduction?: 'FULL' | 'PARTIAL' | 'NONE' | null }[];
}

export interface ErpTaxEntryInput {
    bookId: string;
    commandId: string;
    /** A document of the book, or MANUAL for a customs declaration, an annual adjustment or another reviewed record. */
    sourceKind: TaxDocumentKind | 'MANUAL';
    /** The document. For MANUAL, the record being replaced, absent for a new one. */
    sourceId?: string;
    decision: 'INCLUDE' | 'EXCLUDE' | 'UNSUPPORTED';
    /** The period to report it in; the document's own when absent. */
    periodCode?: string;
    subject?: string;
    lines?: ErpTaxLineInput[];
    evidenceCodes?: string[];
    supportRef?: string;
    /** Where other proof of a buyer's status is kept, for an EU number VIES does not confirm (Reg. 282/2011 art. 18). */
    numberProofRef?: string;
    /** The self-charge protocol's own number and day. */
    protocolNumber?: string;
    protocolDay?: string;
    taxPointDay?: string;
    exclusionCode?: string;
    unsupportedCode?: string;
    manual?: ErpTaxManualInput;
}

const entrySelect = {
    id: true, bookId: true, sourceKind: true, sourceId: true, sourceHash: true, register: true, documentCode: true, documentNumber: true,
    documentDay: true, taxPointDay: true, originPeriodCode: true, periodCode: true, currency: true, counterpartyJson: true, subject: true,
    linesJson: true, evidenceCode: true, supportRef: true, originalEntryId: true, supersedesEntryId: true, rulesetVersion: true, entryStatus: true,
    holdCode: true, blockCode: true, exclusionCode: true, correctionBasis: true, decidedByUserId: true, decidedAlone: true, decidedAt: true, contentHash: true,
    commandHash: true, createdByUserId: true, version: true, createdAt: true, numberStanding: true, numberProofRef: true,
} as const;
type EntryRow = Prisma.ErpTaxEntryGetPayload<{ select: typeof entrySelect }>;

export function taxEntryView(e: EntryRow) {
    const { counterpartyJson, linesJson, commandHash: _commandHash, evidenceCode, ...rest } = e;
    return {
        ...rest, documentDay: dateAsDay(e.documentDay), taxPointDay: dateAsDay(e.taxPointDay), evidenceCodes: evidenceCode ? evidenceCode.split('+') : [],
        counterparty: counterpartyJson as unknown as TaxCounterparty, lines: linesJson as unknown as TaxLine[],
    };
}
export type ErpTaxEntryView = ReturnType<typeof taxEntryView>;

/** An entry as the registers read it. */
export function taxEntryFacts(e: EntryRow): TaxEntryFacts {
    return {
        id: e.id, sourceKind: e.sourceKind, sourceId: e.sourceId, register: e.register as TaxEntryFacts['register'], documentCode: e.documentCode,
        documentNumber: e.documentNumber, documentDay: dateAsDay(e.documentDay), taxPointDay: dateAsDay(e.taxPointDay),
        originPeriodCode: e.originPeriodCode, periodCode: e.periodCode, counterparty: e.counterpartyJson as unknown as TaxCounterparty,
        subject: e.subject, lines: e.linesJson as unknown as TaxLine[],
    } as TaxEntryFacts;
}
export const TAX_ENTRY_SELECT = entrySelect;

interface Draft {
    sourceKind: string;
    sourceId: string | null;
    sourceHash: string;
    register: 'SALES' | 'PURCHASES';
    documentCode: string;
    documentNumber: string;
    documentDay: string;
    taxPointDay: string;
    originPeriodCode: string;
    counterparty: TaxCounterparty;
    subject: string;
    lines: readonly TaxLine[];
    evidenceCode: string | null;
    supportRef: string | null;
    blockCode: string | null;
    exclusionCode: string | null;
    relatesToDocumentId: string | null;
    /** Present only where a line rests on the buyer's EU number, so every other decision keeps the hash it had. */
    numberStanding?: NumberStanding;
    numberProofRef?: string;
}

/** The codes that hold only while the buyer is a business with that number (ЗДДС чл. 21 ал. 2). */
const RESTS_ON_NUMBER: readonly string[] = ['OUT_EU_SERVICE'];
type NumberStanding = 'VALID' | 'INVALID' | 'UNKNOWN' | 'NONE';

export function numberStandingOf(standing: Pick<ErpVatStanding, 'state' | 'unanswered'>): NumberStanding {
    if (standing.state !== 'UNCHECKED') return standing.state;
    return standing.unanswered ? 'UNKNOWN' : 'NONE';
}

/**
 * A service reported as made to an EU business rests on a number VIES
 * confirms, or on other proof a person names. Without either it stays
 * undecided: in no box, and not in VIES. The document itself is not touched.
 */
async function withNumberStanding(db: PrismaTx, ctx: RequestContext, draft: Draft, input: ErpTaxEntryInput): Promise<Draft> {
    if (draft.register !== 'SALES' || draft.blockCode !== null || !draft.lines.some((l) => RESTS_ON_NUMBER.includes(l.taxCode ?? ''))) return draft;
    const number = viesNumberOfText(draft.counterparty.vatNumber);
    const numberStanding = number ? numberStandingOf((await vatStandingInTx(db, ctx.tenantId, number, null)).now) : 'NONE';
    const proof = input.numberProofRef ? cleanTaxRef(input.numberProofRef, 'numberProofRef') : null;
    if (numberStanding !== 'VALID' && proof === null) {
        throw new ConflictError('VIES has not confirmed the customer\'s VAT number. Check it, or name where other proof of the business is kept.', {
            reason: 'ERP_TAX_EU_NUMBER_NOT_CONFIRMED', standing: numberStanding,
        });
    }
    return { ...draft, numberStanding, ...(proof === null ? {} : { numberProofRef: proof }) };
}

function cleanDay(value: unknown, field: string): string {
    if (typeof value !== 'string' || !isCalendarDay(value)) throw badRequest('A day is written YYYY-MM-DD.', { reason: 'ERP_FIELD_INVALID', field });
    return value;
}

function cleanSubject(value: string | null | undefined): string {
    const v = sanitizePlainText(value ?? '').replace(/\s+/g, ' ').trim();
    if (v === '') return DEFAULT_SUBJECT;
    if (unencodable(v).length > 0) throw badRequest('The files take Bulgarian and Latin letters only.', { reason: 'ERP_TAX_TEXT_NOT_ENCODABLE', field: 'subject' });
    return v.slice(0, SUBJECT_MAX).trim();
}

function cleanEvidence(input: ErpTaxEntryInput): { codes: string[]; supportRef: string | null } {
    const codes = [...new Set((input.evidenceCodes ?? []).map((c) => oneOf(c, ERP_TAX_EVIDENCE, 'evidenceCodes')))].filter((c) => c !== 'NONE').sort();
    return { codes, supportRef: input.supportRef ? cleanTaxRef(input.supportRef, 'supportRef') : null };
}

function cleanChoices(input: ErpTaxEntryInput): LineChoice[] {
    if (!Array.isArray(input.lines) || input.lines.length === 0) throw badRequest('Each line of the document needs a VAT code.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    return input.lines.map((l) => ({
        lineNo: l.lineNo, taxCode: l.taxCode, deduction: l.deduction ? oneOf(l.deduction, ERP_TAX_DEDUCTIONS, 'deduction') : null,
    }));
}

function settle(classified: Classified): { lines: readonly TaxLine[]; blockCode: string | null } {
    if (classified.kind === 'PROBLEMS') {
        throw badRequest('These VAT codes do not fit the document.', { reason: 'ERP_TAX_CLASSIFICATION', problems: classified.problems });
    }
    return { lines: classified.lines, blockCode: classified.kind === 'BLOCKED' ? classified.blockCode : null };
}

/** The entry a document and a person's decision about it make. */
async function draftOfDocument(db: PrismaTx, ctx: RequestContext, input: ErpTaxEntryInput): Promise<Draft> {
    const kind = input.sourceKind as TaxDocumentKind;
    const source = await readTaxSourceInTx(db, ctx, input.bookId, kind, input.sourceId ?? '');
    const evidence = cleanEvidence(input);
    const base: Draft = {
        sourceKind: source.sourceKind, sourceId: source.sourceId, sourceHash: source.sourceHash, register: source.register,
        documentCode: source.documentCode, documentNumber: source.documentNumber, documentDay: source.documentDay, taxPointDay: source.taxPointDay,
        originPeriodCode: source.naturalPeriodCode, counterparty: source.counterparty, subject: cleanSubject(input.subject ?? source.subject),
        lines: [], evidenceCode: evidence.codes.join('+') || null, supportRef: evidence.supportRef, blockCode: null, exclusionCode: null,
        relatesToDocumentId: source.relatesToDocumentId,
    };
    // A voided number is listed with zero amounts whatever its lines were.
    if (source.voided) {
        if (input.decision !== 'INCLUDE') throw new ConflictError('A voided document keeps its number in the sales register.', { reason: 'ERP_TAX_VOIDED_IS_LISTED' });
        return { ...base, lines: VOIDED_LINES };
    }
    if (input.decision === 'UNSUPPORTED') return { ...base, blockCode: oneOf(input.unsupportedCode, ERP_TAX_UNSUPPORTED, 'unsupportedCode') };
    if (input.decision === 'EXCLUDE') {
        return { ...base, exclusionCode: oneOf(input.exclusionCode, ERP_TAX_EXCLUSIONS, 'exclusionCode'), supportRef: cleanTaxRef(input.supportRef, 'supportRef') };
    }
    const choices = cleanChoices(input);
    const own = rulesOfPeriod(source.naturalPeriodCode).ruleset;
    let draft = base;
    if (source.register === 'PURCHASES' && takesProtocol(own, choices, source.taxPointDay)) {
        // The tax is ours to charge: the protocol is the document the registers name.
        const { documentNumber, documentDay, taxPointDay } = protocolNamed(source, input);
        const codes = [...new Set([...evidence.codes, 'PROTOCOL'])].sort();
        draft = {
            ...base, documentCode: '09', documentNumber, documentDay, taxPointDay, originPeriodCode: periodOfDay(taxPointDay),
            evidenceCode: codes.join('+'), supportRef: evidence.supportRef ?? documentNumber,
        };
    }
    const { ruleset } = rulesOfPeriod(draft.originPeriodCode);
    const settled = settle(classifyDocument({
        ruleset, register: source.register, sign: source.sign, documentCurrency: source.currency,
        periodCurrency: periodBounds(input.periodCode ? cleanPeriodCode(input.periodCode) : draft.originPeriodCode).currency,
        documentCode: draft.documentCode, taxPointDay: draft.taxPointDay, counterparty: draft.counterparty, lines: source.lines, choices,
        evidenceCodes: draft.evidenceCode?.split('+') ?? [], supportRef: draft.supportRef,
    }));
    return withNumberStanding(db, ctx, { ...draft, ...settled }, input);
}

/** The bill's own protocol, or the one a person names that was issued elsewhere. */
function protocolNamed(source: TaxSource, input: ErpTaxEntryInput): { documentNumber: string; documentDay: string; taxPointDay: string } {
    const own = source.protocol;
    if (own) {
        if (input.protocolNumber !== undefined && cleanProtocolNumber(input.protocolNumber) !== own.documentNumber) {
            throw new ConflictError('This bill has a protocol of another number.', { reason: 'ERP_TAX_PROTOCOL_DIFFERS', protocolNumber: own.documentNumber });
        }
        return { documentNumber: own.documentNumber, documentDay: own.protocolDay, taxPointDay: own.taxPointDay };
    }
    const documentDay = cleanDay(input.protocolDay, 'protocolDay');
    const taxPointDay = input.taxPointDay ? cleanDay(input.taxPointDay, 'taxPointDay') : source.taxPointDay;
    if (documentDay < taxPointDay) throw badRequest('A protocol is not issued before the tax point.', { reason: 'ERP_FIELD_INVALID', field: 'protocolDay' });
    return { documentNumber: cleanProtocolNumber(input.protocolNumber), documentDay, taxPointDay };
}

function cleanProtocolNumber(value: unknown): string {
    if (typeof value !== 'string' || !/^[0-9]{1,10}$/.test(value.trim())) {
        throw badRequest('A protocol number is 1 to 10 digits.', { reason: 'ERP_FIELD_INVALID', field: 'protocolNumber' });
    }
    return value.trim().padStart(10, '0');
}

function cleanManualCounterparty(input: ErpTaxManualInput['counterparty']): TaxCounterparty {
    const legalName = sanitizePlainText(input.legalName ?? '').replace(/\s+/g, ' ').trim();
    if (legalName.length < 1 || legalName.length > 200) throw badRequest('A counterparty has a legal name.', { reason: 'ERP_FIELD_INVALID', field: 'legalName' });
    if (!/^[A-Z]{2}$/.test(input.countryCode ?? '')) throw badRequest('A country is two capital letters.', { reason: 'ERP_FIELD_INVALID', field: 'countryCode' });
    const vatNumber = input.vatNumber ? input.vatNumber.replace(/\s+/g, '').toUpperCase() : null;
    const companyNumber = input.companyNumber ? input.companyNumber.replace(/\s+/g, '') : null;
    if (vatNumber !== null && !/^[A-Z]{2}[A-Z0-9+*]{2,13}$/.test(vatNumber)) throw badRequest('A VAT number starts with its country.', { reason: 'ERP_FIELD_INVALID', field: 'vatNumber' });
    if (companyNumber !== null && !/^[A-Za-z0-9-]{1,20}$/.test(companyNumber)) throw badRequest('A company number is 1 to 20 letters or digits.', { reason: 'ERP_FIELD_INVALID', field: 'companyNumber' });
    return { vatNumber, companyNumber, legalName, countryCode: input.countryCode };
}

/** A record with no document in the book: its figures are typed, so it names what supports them. */
function draftOfManual(ruleset: ErpTaxRuleset, input: ErpTaxEntryInput): Draft {
    const m = input.manual;
    if (!m) throw badRequest('A manual record states its own figures.', { reason: 'ERP_FIELD_INVALID', field: 'manual' });
    const register = oneOf(m.register, ERP_TAX_REGISTERS, 'register');
    const documentDay = cleanDay(m.documentDay, 'documentDay');
    const taxPointDay = cleanDay(m.taxPointDay, 'taxPointDay');
    if (typeof m.documentNumber !== 'string' || !/^[A-Za-z0-9А-Яа-я./-]{1,20}$/.test(m.documentNumber.trim())) {
        throw badRequest('A document number is 1 to 20 letters or digits.', { reason: 'ERP_FIELD_INVALID', field: 'documentNumber' });
    }
    if (!Array.isArray(m.lines) || m.lines.length === 0 || m.lines.length > 50) throw badRequest('A record has 1 to 50 lines.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
    const counterparty = cleanManualCounterparty(m.counterparty);
    const evidence = cleanEvidence(input);
    const supportRef = cleanTaxRef(input.supportRef, 'supportRef');
    let blockCode: string | null = null;
    const problems: { lineNo: number; problem: string }[] = [];
    const lines = m.lines.map((l, index): TaxLine => {
        const line: TaxLine = { taxCode: l.taxCode, baseMinor: l.baseMinor, vatMinor: l.vatMinor, deduction: l.deduction ?? null };
        for (const amount of [l.baseMinor, l.vatMinor]) {
            if (!Number.isSafeInteger(amount) || Math.abs(amount) > 2_000_000_000) throw badRequest('An amount is whole cents within the limit.', { reason: 'ERP_FIELD_INVALID', field: 'lines' });
        }
        const rule = taxCodeOn(ruleset, l.taxCode, taxPointDay);
        const wanted = (rule?.evidence ?? []).filter((e) => e !== 'NONE');
        if (wanted.length > 0 && !wanted.some((e) => evidence.codes.includes(e))) blockCode = blockCode ?? 'EVIDENCE_MISSING';
        if (rule?.register === 'PURCHASES' && rule.family === 'DOMESTIC' && !isBulgarianVat(counterparty.vatNumber)) blockCode = blockCode ?? 'SUPPLIER_VAT_NUMBER_MISSING';
        for (const problem of taxLineProblems(ruleset, line, { taxPointDay, documentCode: m.documentCode, register, vatNumber: counterparty.vatNumber })) {
            if (problem === 'EU_VAT_NUMBER_MISSING') blockCode = blockCode ?? 'EU_VAT_NUMBER_MISSING';
            else problems.push({ lineNo: index + 1, problem });
        }
        return line;
    });
    if (problems.length > 0) throw badRequest('These VAT codes do not fit the document.', { reason: 'ERP_TAX_CLASSIFICATION', problems });
    const content = { register, documentCode: m.documentCode, documentNumber: m.documentNumber.trim(), documentDay, taxPointDay, counterparty, lines, supportRef };
    return {
        ...content, sourceKind: 'MANUAL', sourceId: input.sourceId ?? null, sourceHash: contentHashOf(content),
        originPeriodCode: periodOfDay(register === 'SALES' ? documentDay : taxPointDay), subject: cleanSubject(input.subject), evidenceCode: evidence.codes.join('+') || null,
        blockCode, exclusionCode: null, relatesToDocumentId: null,
    };
}

function monthsBetween(from: string, to: string): number {
    return (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5)) - Number(from.slice(5));
}

/**
 * The period an entry is aimed at. Output tax belongs to its own period; an
 * input may be claimed there or in one of the next twelve.
 */
function periodWanted(draft: Draft, asked: string | undefined): string {
    const wanted = asked ? cleanPeriodCode(asked) : draft.originPeriodCode;
    const later = monthsBetween(draft.originPeriodCode, wanted);
    const allowed = draft.register === 'PURCHASES' && draft.documentCode !== '09' && draft.documentCode !== '03' ? 12 : 0;
    if (later < 0 || later > allowed) {
        throw new ConflictError('This document is reported in its own period.', { reason: 'ERP_TAX_PERIOD_NOT_ALLOWED', originPeriodCode: draft.originPeriodCode, monthsAllowed: allowed });
    }
    return wanted;
}

function auditDetails(event: string, e: EntryRow, more: Record<string, unknown> = {}): AuditEventDetails {
    return {
        category: 'custom', event, bookId: e.bookId, sourceKind: e.sourceKind, sourceId: e.sourceId, periodCode: e.periodCode,
        entryStatus: e.entryStatus, holdCode: e.holdCode, blockCode: e.blockCode, exclusionCode: e.exclusionCode, contentHash: e.contentHash,
        ...(e.numberStanding ? { numberStanding: e.numberStanding, numberProof: e.numberProofRef !== null } : {}), ...more,
    };
}

/** Drafts whose figures an entry in these periods changes; a held one stops every later return too. */
async function invalidateFor(db: PrismaTx, ctx: RequestContext, bookId: string, periods: readonly string[], held: boolean): Promise<string[]> {
    const list = [...new Set(periods)].sort();
    return invalidateDraftsInTx(db, ctx, bookId, { periodCode: held ? { gte: list[0] } : { in: list } });
}

async function readEntry(db: PrismaTx, ctx: RequestContext, entryId: string): Promise<EntryRow> {
    if (!isErpRecordId(entryId)) throw notFound('Tax entry not found.');
    const row = await db.erpTaxEntry.findFirst({ where: { id: entryId, tenantId: ctx.tenantId }, select: entrySelect });
    if (!row) throw notFound('Tax entry not found.');
    return row;
}

/** Decide how a document is reported, or that it is not. Replaces the decision before it. */
export async function decideErpTaxSource(ctx: RequestContext, input: ErpTaxEntryInput) {
    await assertErpPerson(ctx, 'accounting_manage', 'ErpTaxEntry', input.sourceId ?? '-');
    const commandId = assertErpCommandId(input.commandId);
    const commandHash = erpFingerprint({ ...input, by: ctx.userId });
    oneOf(input.decision, ['INCLUDE', 'EXCLUDE', 'UNSUPPORTED'] as const, 'decision');
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, input.bookId);
        await lockTaxBook(db, book.id);
        const before = await db.erpTaxEntry.findFirst({ where: { tenantId: ctx.tenantId, commandId }, select: entrySelect });
        if (before) {
            if (before.commandHash !== commandHash) throw new ConflictError('This command id was used for another decision.', { reason: 'ERP_COMMAND_REUSED' });
            return { ...taxEntryView(before), invalidated: [] as string[], replayed: true };
        }
        const manualReplaces = input.sourceKind === 'MANUAL' && input.sourceId
            ? await db.erpTaxEntry.findFirst({
                where: { tenantId: ctx.tenantId, bookId: book.id, sourceKind: 'MANUAL', sourceId: input.sourceId, entryStatus: { in: LIVE } }, select: entrySelect,
            })
            : null;
        if (input.sourceKind === 'MANUAL' && input.sourceId && !manualReplaces) throw notFound('Tax entry not found.');
        let draft: Draft;
        if (input.sourceKind !== 'MANUAL') {
            draft = await draftOfDocument(db, ctx, input);
        } else if (manualReplaces && input.decision === 'EXCLUDE') {
            const { numberStanding: _standing, numberProofRef: _proof, ...v } = taxEntryView(manualReplaces);
            draft = {
                ...v, register: v.register as Draft['register'], evidenceCode: manualReplaces.evidenceCode, lines: [],
                blockCode: null, relatesToDocumentId: null,
                exclusionCode: oneOf(input.exclusionCode, ERP_TAX_EXCLUSIONS, 'exclusionCode'), supportRef: cleanTaxRef(input.supportRef, 'supportRef'),
            };
        } else {
            if (input.decision !== 'INCLUDE') throw badRequest('A new manual record is one to include.', { reason: 'ERP_FIELD_INVALID', field: 'decision' });
            const day = input.manual?.register === 'PURCHASES' ? input.manual.taxPointDay : input.manual?.documentDay;
            draft = await withNumberStanding(db, ctx, draftOfManual(rulesOfPeriod(periodOfDay(cleanDay(day, 'documentDay'))).ruleset, input), input);
        }
        const periodCode = periodWanted(draft, input.periodCode ?? manualReplaces?.periodCode);
        const { ruleset } = rulesOfPeriod(periodCode);

        const sameSource = draft.sourceId
            ? await db.erpTaxEntry.findMany({
                where: { tenantId: ctx.tenantId, bookId: book.id, sourceKind: draft.sourceKind, sourceId: draft.sourceId, entryStatus: { in: [...LIVE, 'HELD'] } },
                select: entrySelect, take: 5,
            })
            : [];
        if (sameSource.some((e) => e.entryStatus === 'HELD')) {
            throw new ConflictError('A decision about this document already waits for a second person.', { reason: 'ERP_TAX_ENTRY_HELD' });
        }
        const live = sameSource.find((e) => e.entryStatus !== 'HELD') ?? null;
        const frozen = new Set((await frozenPackagesInTx(db, ctx.tenantId, book.id)).map((p) => p.periodCode));
        const touchesFiled = frozen.has(periodCode) || (live !== null && frozen.has(live.periodCode));
        // A new typed record gets its id before the hash: deciding it again the same way is then a repeat.
        const sourceId = draft.sourceId ?? `m-${commandHash.slice(0, 24)}`;
        const content = { ...draft, sourceId, periodCode, bookId: book.id, rulesetVersion: ruleset.version };
        const contentHash = contentHashOf(content);
        if (live && live.contentHash === contentHash) return { ...taxEntryView(live), invalidated: [] as string[], replayed: true };

        const original = draft.relatesToDocumentId
            ? await db.erpTaxEntry.findFirst({
                where: { tenantId: ctx.tenantId, bookId: book.id, sourceKind: 'SALES_DOCUMENT', sourceId: draft.relatesToDocumentId, entryStatus: { in: LIVE } }, select: { id: true },
            })
            : null;
        const holdCode = touchesFiled ? 'PERIOD_FILED' : draft.exclusionCode ? 'EXCLUSION_REVIEW' : null;
        const entryStatus = holdCode ? 'HELD' : draft.blockCode ? 'BLOCKED' : 'INCLUDED';
        if (live && !holdCode) {
            await db.erpTaxEntry.updateMany({ where: { id: live.id, tenantId: ctx.tenantId, version: live.version }, data: { entryStatus: 'SUPERSEDED', version: live.version + 1 } });
        }
        const { relatesToDocumentId: _relates, ...stored } = draft;
        const created = await db.erpTaxEntry.create({
            data: {
                tenantId: ctx.tenantId, bookId: book.id, sourceKind: stored.sourceKind, sourceId,
                sourceHash: stored.sourceHash, register: stored.register, documentCode: stored.documentCode, documentNumber: stored.documentNumber,
                documentDay: dayAsDate(stored.documentDay), taxPointDay: dayAsDate(stored.taxPointDay), originPeriodCode: stored.originPeriodCode, periodCode,
                currency: periodBounds(periodCode).currency, counterpartyJson: asJson(stored.counterparty), subject: stored.subject,
                linesJson: asJson(stored.lines), evidenceCode: stored.evidenceCode, supportRef: stored.supportRef, blockCode: stored.blockCode,
                exclusionCode: stored.exclusionCode, numberStanding: stored.numberStanding ?? null, numberProofRef: stored.numberProofRef ?? null,
                originalEntryId: original?.id ?? null, supersedesEntryId: live?.id ?? null, rulesetVersion: ruleset.version,
                entryStatus, holdCode, contentHash, commandId, commandHash, createdByUserId: ctx.userId as string,
            },
            select: entrySelect,
        });
        const invalidated = await invalidateFor(db, ctx, book.id, [periodCode, ...(live ? [live.periodCode] : [])], holdCode !== null);
        await logEvent(db, ctx, {
            action: 'ERP_TAX_ENTRY_RECORDED', entityType: 'ErpTaxEntry', entityId: created.id,
            detailsJson: auditDetails('erp_tax_entry_recorded', created, { supersedesEntryId: live?.id ?? null }),
        });
        return { ...taxEntryView(created), invalidated, replayed: false };
    });
}

export interface ErpTaxEntryDecisionInput {
    expectedVersion: number;
    outcome: 'ACCEPT' | 'DECLINE';
    /** How a filed period is corrected. Required to accept an entry of one. */
    correctionBasis?: string;
    /** The period a late discovery is reported in. */
    periodCode?: string;
}

/** Whether a filed period may be corrected this way today. */
async function assertCorrectionFits(
    db: PrismaTx, ctx: RequestContext, held: EntryRow, live: EntryRow | null, basis: (typeof ERP_TAX_CORRECTIONS)[number], input: ErpTaxEntryDecisionInput, now: Date,
): Promise<string> {
    const packages = await frozenPackagesInTx(db, ctx.tenantId, held.bookId);
    const today = sofiaDay(now);
    if (basis === 'DISCOVERY_PERIOD') {
        // Only a document missed from the return moves to a later one; one
        // already reported is corrected where it was reported.
        if (live && live.entryStatus !== 'EXCLUDED' && packages.some((p) => p.periodCode === live.periodCode)) {
            throw new ConflictError('A document already reported is corrected in the period that reported it.', { reason: 'ERP_TAX_ALREADY_REPORTED' });
        }
        if (held.exclusionCode) throw new ConflictError('Leaving out a document already reported changes the filed period.', { reason: 'ERP_TAX_ALREADY_REPORTED' });
        const target = cleanPeriodCode(input.periodCode);
        const limit = held.register === 'PURCHASES' ? 12 : Number.POSITIVE_INFINITY;
        if (target <= held.periodCode || target > today.slice(0, 7) || packages.some((p) => p.periodCode === target) || monthsBetween(held.originPeriodCode, target) > limit) {
            throw new ConflictError('A late document is reported in a later period that has begun and is not filed.', { reason: 'ERP_TAX_DISCOVERY_PERIOD' });
        }
        const { ruleset } = rulesOfPeriod(target);
        if (periodBounds(target).currency !== held.currency) {
            throw new ConflictError('The correction period has another currency. An accountant decides how it is reported.', { reason: 'ERP_TAX_CORRECTION_CURRENCY', ruleset: ruleset.version });
        }
        return target;
    }
    const affected = packages.filter((p) => p.periodCode === held.periodCode || p.periodCode === live?.periodCode);
    if (affected.some((p) => p.packageStatus === 'APPROVED')) {
        throw new ConflictError('The period\'s package is approved and not sent. Withdraw it, then decide the document again.', { reason: 'ERP_TAX_PACKAGE_WITHDRAW_FIRST' });
    }
    if (affected.some((p) => p.packageStatus === 'RECEIVED')) {
        throw new ConflictError('НАП has not decided the period\'s files yet.', { reason: 'ERP_TAX_PACKAGE_UNDECIDED' });
    }
    if (basis === 'REPLACE_BEFORE_DEADLINE') {
        for (const code of new Set(affected.map((p) => p.periodCode))) {
            if (today > taxDeadline(rulesOfPeriod(code).ruleset, code).dueDay) {
                throw new ConflictError('The period\'s deadline has passed. Files are not replaced after it.', { reason: 'ERP_TAX_DEADLINE_PASSED' });
            }
        }
    }
    return held.periodCode;
}

/** A second person's decision on an exclusion or on a change to a filed period. */
export async function decideErpTaxEntry(ctx: RequestContext, entryId: string, input: ErpTaxEntryDecisionInput, now = new Date()) {
    await assertErpPerson(ctx, 'accounting_approve', 'ErpTaxEntry', entryId);
    const outcome = oneOf(input.outcome, ['ACCEPT', 'DECLINE'] as const, 'outcome');
    const decided = await runInTenantContext(ctx, async (db) => {
        await lockTaxBook(db, (await readEntry(db, ctx, entryId)).bookId);
        const held = await readEntry(db, ctx, entryId);
        if (held.entryStatus !== 'HELD') {
            const wanted = outcome === 'DECLINE' ? 'SUPERSEDED' : held.exclusionCode ? 'EXCLUDED' : held.blockCode ? 'BLOCKED' : 'INCLUDED';
            if (held.decidedByUserId === ctx.userId && held.entryStatus === wanted && held.version === input.expectedVersion + 1) {
                return { ...taxEntryView(held), invalidated: [] as string[], replayed: true };
            }
            throw new ConflictError('This entry is already decided.', { reason: 'ERP_TAX_ENTRY_DECIDED' });
        }
        if (held.version !== input.expectedVersion) throw erpStaleVersion('tax entry', taxEntryView(held));
        const decidedAlone = held.createdByUserId === ctx.userId;
        if (decidedAlone && !(await onePersonAllowedInTx(db, ctx, held.bookId))) return 'SECOND_PERSON' as const;
        const live = held.supersedesEntryId ? await readEntry(db, ctx, held.supersedesEntryId) : null;
        if (outcome === 'DECLINE') {
            const row = await moveEntry(db, ctx, held, { entryStatus: 'SUPERSEDED', decidedByUserId: ctx.userId, decidedAlone, decidedAt: now });
            await logEvent(db, ctx, { action: 'ERP_TAX_ENTRY_DECLINED', entityType: 'ErpTaxEntry', entityId: row.id, detailsJson: auditDetails('erp_tax_entry_declined', row, { decidedAlone }) });
            return { ...taxEntryView(row), invalidated: await invalidateFor(db, ctx, held.bookId, [held.periodCode], true), replayed: false };
        }
        if (held.blockCode) throw new ConflictError('A blocked case is decided another way before it changes a filed period.', { reason: 'ERP_TAX_ENTRY_BLOCKED', blockCode: held.blockCode });
        // The document may have changed while the decision waited.
        if (held.sourceKind !== 'MANUAL') {
            const source = await readTaxSourceInTx(db, ctx, held.bookId, held.sourceKind as TaxDocumentKind, held.sourceId);
            if (source.sourceHash !== held.sourceHash) throw new ConflictError('The document changed. Decide it again.', { reason: 'ERP_TAX_SOURCE_CHANGED' });
        }
        let periodCode = held.periodCode;
        let correctionBasis: string | null = null;
        if (held.holdCode === 'PERIOD_FILED') {
            const basis = oneOf(input.correctionBasis, ERP_TAX_CORRECTIONS, 'correctionBasis');
            periodCode = await assertCorrectionFits(db, ctx, held, live, basis, input, now);
            correctionBasis = basis;
        }
        if (live && LIVE.includes(live.entryStatus)) await moveEntry(db, ctx, live, { entryStatus: 'SUPERSEDED' });
        const row = await moveEntry(db, ctx, held, {
            entryStatus: held.exclusionCode ? 'EXCLUDED' : 'INCLUDED', periodCode, correctionBasis, decidedByUserId: ctx.userId, decidedAlone, decidedAt: now,
        });
        await logEvent(db, ctx, {
            action: 'ERP_TAX_ENTRY_DECIDED', entityType: 'ErpTaxEntry', entityId: row.id,
            detailsJson: auditDetails('erp_tax_entry_decided', row, { correctionBasis, originPeriodCode: row.originPeriodCode, decidedAlone }),
        });
        return { ...taxEntryView(row), invalidated: await invalidateFor(db, ctx, held.bookId, [held.periodCode, periodCode], true), replayed: false };
    });
    if (decided === 'SECOND_PERSON') {
        await recordErpDenial(ctx, 'ErpTaxEntry', entryId, 'ERP_TAX_SELF_DECISION');
        throw forbidden('Another person decides what you recorded.', { reason: 'ERP_TAX_SELF_DECISION' });
    }
    return decided;
}

async function moveEntry(db: PrismaTx, ctx: RequestContext, from: EntryRow, data: Prisma.ErpTaxEntryUncheckedUpdateManyInput): Promise<EntryRow> {
    const moved = await db.erpTaxEntry.updateMany({
        where: { id: from.id, tenantId: ctx.tenantId, version: from.version }, data: { ...data, version: from.version + 1 },
    });
    if (moved.count !== 1) throw erpStaleVersion('tax entry', taxEntryView(from));
    return readEntry(db, ctx, from.id);
}

export async function getErpTaxEntry(ctx: RequestContext, entryId: string) {
    await assertErp(ctx, 'view', 'ErpTaxEntry', entryId);
    return runInTenantContext(ctx, async (db) => {
        const row = await readEntry(db, ctx, entryId);
        const history = await db.erpTaxEntry.findMany({
            where: { tenantId: ctx.tenantId, sourceKind: row.sourceKind, sourceId: row.sourceId, id: { not: row.id } }, orderBy: { createdAt: 'desc' }, take: 50, select: entrySelect,
        });
        const own = row.createdByUserId === ctx.userId;
        const separate = own && !(await onePersonAllowedInTx(db, ctx, row.bookId));
        return {
            entry: taxEntryView(row), own, history: history.map(taxEntryView),
            can: {
                replace: isErpPerson(ctx) && holdsErpKey(ctx, 'accounting_manage') && LIVE.includes(row.entryStatus),
                decide: isErpPerson(ctx) && row.entryStatus === 'HELD' && holdsErpKey(ctx, 'accounting_approve') && !separate,
            },
        };
    });
}

export interface ErpTaxEntryListQuery {
    bookId: string;
    periodCode?: string;
    status?: string;
    cursor?: string;
    limit?: number;
}

export async function listErpTaxEntries(ctx: RequestContext, query: ErpTaxEntryListQuery) {
    await assertErp(ctx, 'view', 'ErpTaxEntry', query.bookId);
    const take = erpPageSize(query.limit);
    return runInTenantContext(ctx, async (db) => {
        const book = await readTaxBook(db, ctx, query.bookId);
        const rows = await db.erpTaxEntry.findMany({
            where: {
                tenantId: ctx.tenantId, bookId: book.id,
                ...(query.periodCode ? { periodCode: cleanPeriodCode(query.periodCode) } : {}),
                ...(query.status ? { entryStatus: oneOf(query.status, ['INCLUDED', 'HELD', 'BLOCKED', 'EXCLUDED', 'SUPERSEDED'] as const, 'status') } : {}),
            },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: take + 1, select: entrySelect,
            ...(query.cursor && isErpRecordId(query.cursor) ? { cursor: { id: query.cursor }, skip: 1 } : {}),
        });
        const page = rows.slice(0, take);
        return { rows: page.map(taxEntryView), nextCursor: rows.length > take ? page[page.length - 1].id : null };
    });
}

export { ERP_TAX_BLOCK_CODES };
