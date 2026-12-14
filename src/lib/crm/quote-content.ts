/**
 * A CRM quote revision's canonical content and its digest (Inflect Business
 * P06.1). The digest is what an approval, a presentation and an acceptance
 * name (P06.2), what the document prints and what a finance handoff carries
 * (P06.3), so it is computed from exactly one shape, built from the stored
 * rows by `revisionContentOf`, and re-computed on every read.
 *
 * The content binds the revision to its workspace, its quote and its number,
 * and holds everything the offer says: the buyer and seller as offered, the
 * currency, price basis, rounding rule, template and last valid day, every
 * line as entered and as priced, and the totals. It leaves out who wrote it,
 * when, and under which command: those are facts about the act, not the offer.
 *
 * Server only (it hashes with `node:crypto`).
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '@/lib/canonical-json';

/** The document template every revision written by this build renders with. */
export const CRM_QUOTE_TEMPLATE_VERSION = 'crm-quote/1' as const;
/** The content shape's name, inside the digested object, so a later shape never collides. */
export const CRM_QUOTE_CONTENT_SCHEMA = 'crm-quote-revision/1' as const;

/** The buyer as offered. Every member is copied when the revision is written. */
export interface QuoteBuyerSnapshot {
    accountId: string;
    name: string;
    identifiers: Array<{ kind: string; jurisdiction: string; value: string; verified: boolean }>;
    contactPersonId: string | null;
    contactName: string | null;
    billingAddress: string | null;
}

/** The seller as offered, copied from the workspace's quote settings. */
export interface QuoteSellerSnapshot {
    legalName: string;
    address: string | null;
    companyNumber: string | null;
    vatNumber: string | null;
    contactEmail: string | null;
    contactPhone: string | null;
}

export interface QuoteContentLine {
    position: number;
    productId: string | null;
    lineLabel: string;
    unitLabel: string;
    quantity: string;
    unitPrice: string;
    listUnitPrice: string | null;
    discountBp: number;
    taxRateBp: number;
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
}

export interface QuoteContentInput {
    tenantId: string;
    quoteId: string;
    quoteNumber: number;
    revisionNumber: number;
    currency: string;
    priceBasis: 'NET' | 'GROSS';
    roundingRule: string;
    templateVersion: string;
    /** `YYYY-MM-DD`. */
    validUntil: string;
    buyer: QuoteBuyerSnapshot;
    seller: QuoteSellerSnapshot;
    lines: QuoteContentLine[];
    netMinor: number;
    taxMinor: number;
    grossMinor: number;
    maxDiscountBp: number;
    taxBreakdown: Array<{ taxRateBp: number; netMinor: number; taxMinor: number; grossMinor: number }>;
}

/** The object the digest is made over. Lines in position order; keys are sorted by `canonicalJson`. */
export function revisionContentOf(input: QuoteContentInput): Record<string, unknown> {
    return {
        schema: CRM_QUOTE_CONTENT_SCHEMA,
        tenantId: input.tenantId,
        quoteId: input.quoteId,
        quoteNumber: input.quoteNumber,
        revisionNumber: input.revisionNumber,
        currency: input.currency,
        priceBasis: input.priceBasis,
        roundingRule: input.roundingRule,
        templateVersion: input.templateVersion,
        validUntil: input.validUntil,
        buyer: {
            accountId: input.buyer.accountId,
            name: input.buyer.name,
            identifiers: input.buyer.identifiers.map((i) => ({
                kind: i.kind,
                jurisdiction: i.jurisdiction,
                value: i.value,
                verified: i.verified,
            })),
            contactPersonId: input.buyer.contactPersonId,
            contactName: input.buyer.contactName,
            billingAddress: input.buyer.billingAddress,
        },
        seller: {
            legalName: input.seller.legalName,
            address: input.seller.address,
            companyNumber: input.seller.companyNumber,
            vatNumber: input.seller.vatNumber,
            contactEmail: input.seller.contactEmail,
            contactPhone: input.seller.contactPhone,
        },
        lines: [...input.lines]
            .sort((a, b) => a.position - b.position)
            .map((l) => ({
                position: l.position,
                productId: l.productId,
                lineLabel: l.lineLabel,
                unitLabel: l.unitLabel,
                quantity: l.quantity,
                unitPrice: l.unitPrice,
                listUnitPrice: l.listUnitPrice,
                discountBp: l.discountBp,
                taxRateBp: l.taxRateBp,
                netMinor: l.netMinor,
                taxMinor: l.taxMinor,
                grossMinor: l.grossMinor,
            })),
        totals: {
            netMinor: input.netMinor,
            taxMinor: input.taxMinor,
            grossMinor: input.grossMinor,
            maxDiscountBp: input.maxDiscountBp,
            taxBreakdown: [...input.taxBreakdown]
                .sort((a, b) => a.taxRateBp - b.taxRateBp)
                .map((b) => ({ taxRateBp: b.taxRateBp, netMinor: b.netMinor, taxMinor: b.taxMinor, grossMinor: b.grossMinor })),
        },
    };
}

/** Lowercase hex SHA-256 of the canonical content. */
export function revisionContentHash(input: QuoteContentInput): string {
    return createHash('sha256').update(canonicalJson(revisionContentOf(input)), 'utf8').digest('hex');
}
