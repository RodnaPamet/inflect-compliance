/**
 * `crm-invoice-issued/1`: how an issuer tells CRM that a CRM invoice request
 * has its invoice (D8, D16 in `docs/inflect-business/module-contracts.md`).
 *
 * It is the answer to `crm-invoice-request/1`: the issuing module received a
 * request naming CRM's invoice intent by id, issued the invoice in its own
 * books, and answers with a copy of the invoice's reference. By value, no key
 * and no shared table: CRM never reads the issuer's records and the issuer
 * never reads CRM's.
 *
 * The message states the document as it stands (issued, or issued and voided
 * since), never a change, so messages about one document may arrive in any
 * order or twice. `contentDigest` covers what never changes about it; CRM
 * keeps it and refuses the same document told differently.
 *
 * No person and no customer is named: CRM knows whom its request was for.
 *
 * A contract: self-contained, importing nothing of CRM's own.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { canonicalJson } from '@/lib/canonical-json';

export const CRM_INVOICE_ISSUED_CONTRACT = 'crm-invoice-issued/1';

/** The job that hands the message to CRM. It runs only while the workspace holds CRM. */
export const CRM_INVOICE_ISSUED_JOB = 'crm-invoice-issued';

const recordId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);
const day = z.iso.date();

export const crmInvoiceIssuedSchema = z.object({
    contractVersion: z.literal(CRM_INVOICE_ISSUED_CONTRACT),
    tenantId: z.string().min(1).max(200),
    /** The request's own reference: CRM's invoice intent id. */
    requestRef: z.string().regex(/^[A-Za-z0-9._:-]{1,64}$/),
    /** The request's revision the invoice was issued for. */
    requestRevision: z.number().int().min(1),
    /** The issuer's document and book, by its own ids: CRM compares them, never resolves them. */
    documentId: recordId,
    bookId: recordId,
    documentNumber: z.string().min(1).max(100),
    issueDay: day,
    currency: z.string().regex(/^[A-Z]{3}$/),
    grossMinor: z.number().int().min(0),
    contentDigest: z.string().regex(/^[0-9a-f]{64}$/),
    /** When it was voided in the issuer's books, or null while it stands. */
    voidedAt: z.iso.datetime().nullable(),
}).strict();

export type CrmInvoiceIssued = z.infer<typeof crmInvoiceIssuedSchema>;

/** SHA-256 over everything but the digest itself and the one thing that may change later, the void. */
export function crmInvoiceIssuedDigest(message: Omit<CrmInvoiceIssued, 'contentDigest' | 'voidedAt'>): string {
    const { contractVersion, tenantId, requestRef, requestRevision, documentId, bookId, documentNumber, issueDay, currency, grossMinor } = message;
    return createHash('sha256').update(canonicalJson({
        contractVersion, tenantId, requestRef, requestRevision, documentId, bookId, documentNumber, issueDay, currency, grossMinor,
    }), 'utf8').digest('hex');
}

/** A message as received: its shape, and that its digest is of its own content. Null when it is neither. */
export function parseCrmInvoiceIssued(value: unknown): CrmInvoiceIssued | null {
    const parsed = crmInvoiceIssuedSchema.safeParse(value);
    return parsed.success && parsed.data.contentDigest === crmInvoiceIssuedDigest(parsed.data) ? parsed.data : null;
}
