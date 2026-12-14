/**
 * Request shapes of CRM's quote API (Inflect Business P06.1). Every body is
 * strict: a member the route does not take is a 400, never ignored, so a body
 * cannot name a workspace, an amount it computed, a total, a digest or a
 * status. Lines carry what a seller types (a product, a quantity, a price, a
 * discount, a rate); the server prices them.
 *
 * A quantity, a price and a percentage are decimal TEXT (`"2"`, `"2000.00"`,
 * `"12.5"`): a JSON number is refused, so no value ever passes through a
 * binary float.
 */
import { z } from 'zod';
import type { CrmQuotePriceBasis } from '@prisma/client';
import { QUOTE_ACCEPTANCE_METHODS, QUOTE_DECISION_ACTIONS } from '@/lib/crm/quote-approval';

const id = z.string().min(1).max(64);
const version = z.number().int().min(1);
const decimal = z.string().max(32);
const percent = z.string().max(8);
const day = z.string().max(10);
const commandKey = z.string().max(200);
/** Spelled out so a request never depends on which build of the client runs; a unit test holds it to the enum. */
export const CRM_QUOTE_PRICE_BASIS_VALUES = ['NET', 'GROSS'] as const satisfies readonly CrmQuotePriceBasis[];

const line = z
    .object({
        productId: id.nullable().optional(),
        lineLabel: z.string().max(600).nullable().optional(),
        unitLabel: z.string().max(40).nullable().optional(),
        quantity: decimal,
        unitPrice: decimal.nullable().optional(),
        discountPercent: percent.nullable().optional(),
        taxRatePercent: percent.nullable().optional(),
    })
    .strict();

const terms = {
    lines: z.array(line).min(1).max(100),
    priceBasis: z.enum(CRM_QUOTE_PRICE_BASIS_VALUES).optional(),
    validUntil: day.optional(),
    contactPersonId: id.nullable().optional(),
    billingAddress: z.string().max(600).nullable().optional(),
};

export const CrmQuoteListQuery = z
    .object({
        dealId: id.optional(),
        accountId: id.optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();

export const CrmQuoteCreateBody = z
    .object({
        dealId: id,
        ...terms,
        /** Or the `Idempotency-Key` header. */
        createKey: commandKey.optional(),
    })
    .strict();

export const CrmQuoteReviseBody = z
    .object({
        expectedVersion: version,
        ...terms,
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

export const CrmProductListQuery = z
    .object({
        q: z.string().max(200).optional(),
        currency: z.string().max(8).optional(),
        includeRetired: z.enum(['true', 'false']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strip();

export const CrmProductCreateBody = z
    .object({
        productName: z.string().max(300),
        unitLabel: z.string().max(40),
        unitPrice: decimal,
        currency: z.string().max(8).optional(),
        taxRatePercent: percent,
    })
    .strict();

export const CrmProductUpdateBody = z
    .object({
        expectedVersion: version,
        productName: z.string().max(300).optional(),
        unitLabel: z.string().max(40).optional(),
        unitPrice: decimal.optional(),
        currency: z.string().max(8).optional(),
        taxRatePercent: percent.optional(),
        active: z.boolean().optional(),
    })
    .strict();

const sellerText = z.string().max(600).nullable().optional();

export const CrmQuoteSettingsBody = z
    .object({
        expectedVersion: version,
        seller: z
            .object({
                legalName: sellerText,
                address: sellerText,
                companyNumber: sellerText,
                vatNumber: sellerText,
                contactEmail: sellerText,
                contactPhone: sellerText,
            })
            .strict()
            .optional(),
        defaultValidityDays: z.number().int().optional(),
        defaultTaxRatePercent: percent.optional(),
        /** P06.2: a discount above this percentage needs an approval. */
        approvalDiscountPercent: percent.optional(),
        approvalForCustomLines: z.boolean().optional(),
    })
    .strict();

/**
 * A decision on a revision (P06.2): the action, the content hash the caller
 * read, and what the action needs. EXPIRE is the server's own step, so it is
 * not an action a body may name. A reason code and an acceptance method are
 * closed lists the usecase checks; the acceptance time is an ISO date-time.
 */
export const CrmQuoteDecisionBody = z
    .object({
        action: z.enum(QUOTE_DECISION_ACTIONS),
        expectedHash: z.string().max(64),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
        reasonCode: z.string().max(40).optional(),
        note: z.string().max(4000).optional(),
        acceptance: z
            .object({
                method: z.enum(QUOTE_ACCEPTANCE_METHODS),
                customerAcceptedAt: z.string().max(40),
                signatoryName: z.string().max(300).optional(),
                reference: z.string().max(300).optional(),
            })
            .strict()
            .optional(),
    })
    .strict();

// ─── Documents, links and the presentation log (P06.3a) ─────────────────────

/** Spelled out so a request never depends on which build of the client runs; a unit test holds it to the enum. */
export const CRM_QUOTE_PRESENTATION_CHANNEL_VALUES = ['IN_PERSON', 'EMAIL', 'POST', 'PHONE', 'LINK', 'OTHER'] as const;
export const CRM_QUOTE_DOCUMENT_LOCALE_VALUES = ['bg', 'en'] as const;

/** `?locale=bg|en` on a revision's document. */
export const CrmQuoteDocumentQuery = z
    .object({ locale: z.enum(CRM_QUOTE_DOCUMENT_LOCALE_VALUES) })
    .strict();

/** A customer link to the stored offer in one language, for 1 to 30 days. */
export const CrmQuoteDocumentLinkBody = z
    .object({
        locale: z.enum(CRM_QUOTE_DOCUMENT_LOCALE_VALUES),
        expiresInDays: z.number().int().min(1).max(30).optional(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();

/** One entry of the presentation log: how, when, to whom, and what was handed over. */
export const CrmQuotePresentationBody = z
    .object({
        expectedHash: z.string().max(64),
        channel: z.enum(CRM_QUOTE_PRESENTATION_CHANNEL_VALUES),
        presentedAt: z.string().max(40),
        presentedToName: z.string().max(300).optional(),
        note: z.string().max(4000).optional(),
        documentId: id.optional(),
        linkId: id.optional(),
        /** Or the `Idempotency-Key` header. */
        commandId: commandKey.optional(),
    })
    .strict();
