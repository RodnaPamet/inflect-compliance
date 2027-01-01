/**
 * The pure rules of ERP issuer routing (Inflect Business P14.3): which
 * issuer is in force on a day, the hash of a received source revision,
 * pricing a sale's lines, the preview journal and whether a binding waits
 * for review. Nothing here reads a database.
 *
 * A source reaches ERP by value: ERP never reads another module's tables.
 * A CRM invoice request arrives through the versioned contract
 * `crm-invoice-request/1`; a native order or manual entry through
 * `erp-source/1`.
 */
import { createHash } from 'crypto';
import { canonicalJson } from '@/lib/canonical-json';
import { priceSale, type SaleLine } from './pricing';

export { ERP_VAT_RATES_BP, priceSale, vatOf, type PricedSale, type SaleLine } from './pricing';

export const ERP_SOURCE_CONTRACT = 'erp-source/1';
export const CRM_INVOICE_REQUEST_CONTRACT = 'crm-invoice-request/1';
export const ERP_SOURCE_CONTRACTS = [ERP_SOURCE_CONTRACT, CRM_INVOICE_REQUEST_CONTRACT] as const;

export type ErpIssuerCode = 'EXTERNAL_HANDOFF' | 'NATIVE_ERP';
export type ErpSourceKindCode = 'NATIVE_ORDER' | 'MANUAL_ENTRY' | 'CRM_INVOICE_REQUEST';

/** The contract a source kind arrives through. */
export function contractFor(kind: ErpSourceKindCode): string {
    return kind === 'CRM_INVOICE_REQUEST' ? CRM_INVOICE_REQUEST_CONTRACT : ERP_SOURCE_CONTRACT;
}

/** At most this many lines in one source. */
export const ERP_SOURCE_MAX_LINES = 200;

/** What a source revision's hash covers. */
export interface SourceContent {
    readonly sourceKind: ErpSourceKindCode;
    readonly sourceRef: string;
    readonly sourceRevision: number;
    readonly contractVersion: string;
    readonly documentDay: string;
    readonly currency: string;
    readonly lines: readonly SaleLine[];
}

/** What a line adds to a hash: a member it does not state is not there, so a line without details hashes as it always did. */
function hashedLine(l: SaleLine): Record<string, string | number> {
    return {
        label: l.label, netMinor: l.netMinor, vatRateBp: l.vatRateBp,
        ...(l.quantity !== undefined ? { quantity: l.quantity } : {}), ...(l.unit !== undefined ? { unit: l.unit } : {}),
        ...(l.unitPrice !== undefined ? { unitPrice: l.unitPrice } : {}), ...(l.discountBp !== undefined ? { discountBp: l.discountBp } : {}),
        ...(l.ground !== undefined ? { ground: l.ground } : {}),
    };
}

/** SHA-256 of a source revision as ERP received it. */
export function sourceContentHash(c: SourceContent): string {
    const canonical = canonicalJson({
        domain: 'inflect-erp-source/1',
        sourceKind: c.sourceKind,
        sourceRef: c.sourceRef,
        sourceRevision: c.sourceRevision,
        contractVersion: c.contractVersion,
        documentDay: c.documentDay,
        currency: c.currency,
        lines: c.lines.map(hashedLine),
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export interface RouteFacts {
    readonly id: string;
    readonly revision: number;
    readonly issuer: ErpIssuerCode;
    readonly effectiveFrom: string;
}

/** The route in force on a day: the latest revision not after it, or none. */
export function routeInForce<R extends RouteFacts>(routes: readonly R[], day: string): R | null {
    let best: R | null = null;
    for (const r of routes) {
        if (r.effectiveFrom <= day && (!best || r.effectiveFrom > best.effectiveFrom)) best = r;
    }
    return best;
}

/** An earlier revision of a source, as routing reads it. */
export interface EarlierRevision {
    readonly issuer: ErpIssuerCode;
    readonly status: 'ROUTED' | 'EXTERNAL_CONFIRMED' | 'HELD_FOR_REVIEW' | 'REVIEWED';
    readonly reviewCode: string | null;
}

/** The revision a later one corrects: the newest earlier one that was not voided. `earlier` is newest first. */
export function correctedRevision<R extends EarlierRevision>(earlier: readonly R[]): R | null {
    return earlier.find((r) => r.reviewCode !== 'VOIDED') ?? null;
}

/**
 * Whether confirming a source would have ERP correct something the external
 * issuer already issued: what the workspace's second-approver rule covers.
 */
export function correctsExternalDocument(input: { readonly issuer: ErpIssuerCode; readonly earlier: readonly EarlierRevision[] }): boolean {
    if (input.issuer !== 'NATIVE_ERP') return false;
    const corrected = correctedRevision(input.earlier);
    return corrected?.issuer === 'EXTERNAL_HANDOFF' && (corrected.status === 'EXTERNAL_CONFIRMED' || corrected.status === 'REVIEWED');
}

/**
 * Whether a settled source may still take its document's reference: the
 * external issuer's, held and then confirmed by a reviewer, with none yet.
 * It is externally confirmed already for every rule that asks
 * (`correctsExternalDocument`), with or without the reference.
 */
export function takesReferenceAfterReview(b: EarlierRevision & { readonly externalDocumentRef: string | null }): boolean {
    return b.issuer === 'EXTERNAL_HANDOFF' && b.status === 'REVIEWED' && b.reviewCode === 'CONFIRMED' && b.externalDocumentRef === null;
}

export type HoldCode = 'LATE_PRIOR_PERIOD' | 'CROSSES_CUTOVER' | 'EXTERNAL_RESULT_UNRESOLVED';

/**
 * Whether a new binding waits for review: its day falls in a closed period
 * (a late prior-period entry), or it is a later revision of a source that an
 * earlier revision, the one before it or the one it corrects, sent to
 * another issuer (a correction across the cutover).
 */
export function holdFor(input: {
    readonly periodStatus: 'OPEN' | 'CLOSED';
    readonly earlier: readonly EarlierRevision[];
    readonly issuer: ErpIssuerCode;
}): HoldCode | null {
    if (input.periodStatus === 'CLOSED') return 'LATE_PRIOR_PERIOD';
    const before = [input.earlier[0], correctedRevision(input.earlier)];
    if (before.some((r) => r && r.issuer !== input.issuer)) return 'CROSSES_CUTOVER';
    return null;
}

/** One line of a preview journal. */
export interface JournalLine {
    readonly account: string;
    readonly side: 'DEBIT' | 'CREDIT';
    readonly amountMinor: number;
    readonly vatRateBp?: number;
}

/**
 * Default accounts of the Bulgarian national chart for a sale: 411
 * customers, 703 revenue from sales of services (702 for goods is the same
 * shape) and 4532 VAT charged on sales. A preview only: nothing is posted.
 */
export const PREVIEW_ACCOUNTS = { receivable: '411', revenue: '703', vatOutput: '4532' } as const;

/**
 * The journal a sale would make: one debit to the customer for the gross,
 * one revenue credit per VAT rate and one VAT credit. Balanced by
 * construction. A book not registered for VAT charges none: a line with a
 * rate above zero is reported, not priced.
 */
export function previewSaleJournal(input: { readonly lines: readonly SaleLine[]; readonly vatRegistered: boolean }) {
    const warnings: string[] = [];
    if (!input.vatRegistered && input.lines.some((l) => l.vatRateBp > 0)) warnings.push('VAT_CHARGED_WITHOUT_REGISTRATION');
    const lines = input.vatRegistered ? input.lines : input.lines.map((l) => ({ ...l, vatRateBp: 0 }));
    const priced = priceSale(lines);
    const journal: JournalLine[] = [
        { account: PREVIEW_ACCOUNTS.receivable, side: 'DEBIT', amountMinor: priced.grossMinor },
        ...priced.byRate.map((r) => ({ account: PREVIEW_ACCOUNTS.revenue, side: 'CREDIT' as const, amountMinor: r.netMinor, vatRateBp: r.vatRateBp })),
    ];
    if (priced.vatMinor !== 0) journal.push({ account: PREVIEW_ACCOUNTS.vatOutput, side: 'CREDIT', amountMinor: priced.vatMinor });
    const debits = journal.filter((j) => j.side === 'DEBIT').reduce((s, j) => s + j.amountMinor, 0);
    const credits = journal.filter((j) => j.side === 'CREDIT').reduce((s, j) => s + j.amountMinor, 0);
    return { priced, journal, balanced: debits === credits, warnings };
}
