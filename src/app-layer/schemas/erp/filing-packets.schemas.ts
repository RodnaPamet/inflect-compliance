/**
 * Request schemas for corporate tax and SAF-T filings (Inflect Business P19).
 * Strict: a `tenantId`, a status, a packet's hash of itself, a signing key or
 * a password in a body is a 400, never ignored. Amounts are decimal text, and
 * a document is only ever a reference and a SHA-256.
 */
import { z } from 'zod';
import { NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/filing/adapters';
import {
    ERP_ATTEMPT_STATUSES, ERP_DATASET_KINDS, ERP_PACKET_SERVICES, ERP_PACKET_STATUSES, ERP_PACKET_WITHDRAW_CODES, ERP_SCOPE_DECISIONS, FILING_FIRST_YEAR, FILING_LAST_YEAR, filingYearKnown,
} from '@/lib/erp/filing/contract';
import { ERP_COMPANY_SIZES, ERP_SAFT_EXEMPT_KINDS, parseFactMinor } from '@/lib/erp/filing/scope-rules';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const moment = z.string().datetime({ offset: true });
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const code = z.string().min(1).max(40);
const ref = z.string().min(1).max(120);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
/** Deadlines are worked out with the Easter table, which ends in 2098, so a later year is refused here. */
const year = z.number().int().min(FILING_FIRST_YEAR).max(FILING_LAST_YEAR);
const service = z.enum(ERP_PACKET_SERVICES);
/** `YYYY`, `YYYY-MM` or `YYYY-MM-DD..YYYY-MM-DD`; the usecase asks whether the service has it. */
const periodLabel = z.string().regex(/^\d{4}(-\d{2})?$|^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/).refine(filingYearKnown, 'The year is out of range.');
const acquisition = z.enum(['PORTAL', 'EMAIL_NOTICE', 'PAPER']);
const cursor = id.optional();
const limit = z.coerce.number().int().min(1).max(200).optional();

/** A year's turnover or receipts as whole cents: a company of the first SAF-T group has more than one ledger entry may hold. */
const factMinor = z.string().min(1).max(24).transform((text, issue) => {
    const minor = parseFactMinor(text);
    if (minor === null) {
        issue.addIssue({ code: 'custom', message: 'An amount is written like 1234.56.' });
        return z.NEVER;
    }
    return minor;
});

// ─── Packets and rules ────────────────────────────────────────────────────

export const ErpFilingPacketListQuery = z
    .object({
        bookId: id, service: service.optional(), datasetKind: z.enum(ERP_DATASET_KINDS).optional(), periodLabel: periodLabel.optional(),
        status: z.enum(ERP_PACKET_STATUSES).optional(), cursor, limit,
    })
    .strict();
export const ErpFilingPacketPrepareBody = z.object({ bookId: id, service, periodLabel, correctsPacketId: id.optional(), commandId }).strict();
export const ErpFilingVersionBody = z.object({ expectedVersion: version }).strict();
/** An approval names the content it read and every warning it accepts. */
export const ErpFilingPacketDecisionBody = z.discriminatedUnion('decision', [
    z.object({ decision: z.literal('APPROVE'), expectedVersion: version, contentHash: sha256, acceptedWarnings: z.array(z.string().min(1).max(80)).max(200) }).strict(),
    z.object({ decision: z.literal('RETURN'), expectedVersion: version }).strict(),
]);
export const ErpFilingPacketWithdrawBody = z.object({ expectedVersion: version, code: z.enum(ERP_PACKET_WITHDRAW_CODES) }).strict();
export const ErpFilingPeriodQuery = z.object({ bookId: id, service, periodLabel }).strict();
export const ErpFilingRulesReviewBody = z
    .object({ bookId: id, service, periodLabel, rulesetHash: sha256, reviewOutcome: z.enum(['APPROVED', 'REFUSED']), opinionRef: ref })
    .strict();

// ─── Whether a filing is owed ─────────────────────────────────────────────

const citFacts = z
    .object({ service: z.literal('CIT_ANNUAL_RETURN'), years: z.array(z.object({ year, hadActivity: z.boolean(), taxDue: z.boolean() }).strict()).max(12) })
    .strict();
const saftFacts = z
    .object({
        service: z.literal('SAF_T'), foundedYear: z.number().int().min(1850).max(FILING_LAST_YEAR).nullable(), vatRegistered: z.boolean(), exemptKind: z.enum(ERP_SAFT_EXEMPT_KINDS).nullable(),
        leftScopeOn: day.nullable(),
        years: z
            .array(z.object({ year, size: z.enum(ERP_COMPANY_SIZES), netSales: factMinor.nullable(), napReceipts: factMinor.nullable() }).strict()
                .transform(({ netSales, napReceipts, ...y }) => ({ ...y, netSalesMinor: netSales, napReceiptsMinor: napReceipts })))
            .max(12),
    })
    .strict();
export const ErpFilingScopeProposeBody = z
    .object({
        bookId: id, facts: z.discriminatedUnion('service', [citFacts, saftFacts]), scopeDecision: z.enum(ERP_SCOPE_DECISIONS), effectiveFrom: day,
        effectiveTo: day.nullable().optional(), basisCode: code, proofRef: ref, proofSha256: sha256, commandId,
    })
    .strict();
export const ErpFilingScopeListQuery = z.object({ bookId: id, service: service.optional(), cursor, limit }).strict();
export const ErpFilingScopeDecisionBody = z.object({ expectedVersion: version, outcome: z.enum(['APPROVED', 'DECLINED']) }).strict();
export const ErpFilingBookQuery = z.object({ bookId: id }).strict();
/** `expectedRevision` is the setting read: 0 while nobody has set one. */
export const ErpFilingApproverSettingBody = z.object({ bookId: id, secondApprover: z.boolean(), expectedRevision: z.number().int().min(0) }).strict();

// ─── Attempts and the calendar ────────────────────────────────────────────

export const ErpFilingCalendarQuery = z.object({ bookId: id, year: z.coerce.number().int().min(FILING_FIRST_YEAR).max(FILING_LAST_YEAR) }).strict();
export const ErpFilingAttemptListQuery = z
    .object({ bookId: id, service: service.optional(), packetId: id.optional(), status: z.enum(ERP_ATTEMPT_STATUSES).optional(), cursor, limit })
    .strict();
export const ErpFilingAttemptPrepareBody = z.object({ packetId: id, authorityId: id, ownerUserId: id, commandId }).strict();
export const ErpFilingAttemptHandoffBody = z
    .object({ expectedVersion: version, commandId, signedSha256: sha256.optional(), timestampSha256: sha256.optional(), recordsLostEffectId: id.optional() })
    .strict();
/** After a handoff a refusal says that nothing was sent, so the usecase asks for what shows it. */
export const ErpFilingAttemptSigningBody = z.object({ expectedVersion: version, commandId, code: z.enum(SIGNING_REFUSED_CODES), evidenceSha256: sha256.optional() }).strict();
export const ErpFilingAttemptUncertainBody = z.object({ expectedVersion: version, commandId, code: z.enum(UNCERTAIN_CODES) }).strict();
export const ErpFilingAttemptNotSentBody = z.object({ expectedVersion: version, commandId, code: z.enum(NOT_SENT_CODES), evidenceSha256: sha256.optional() }).strict();
export const ErpFilingAttemptReceiptBody = z
    .object({ expectedVersion: version, commandId, incomingNumber: ref, receivedAt: moment, acquisition, noticeSha256: sha256.optional() })
    .strict();
export const ErpFilingAttemptReceiptWithdrawalBody = z
    .object({ expectedVersion: version, commandId, code: z.enum(RECEIPT_WITHDRAWN_CODES), acquisition, evidenceSha256: sha256 })
    .strict();
export const ErpFilingAttemptDecisionBody = z
    .object({
        expectedVersion: version, commandId, outcome: z.enum(['ACCEPTED', 'REJECTED']), decidedAt: moment, acquisition, noticeSha256: sha256,
        rejectionCodes: z.array(ref).max(50).optional(), correctionDueDay: day.optional(),
    })
    .strict();
export const ErpFilingAttemptOwnerBody = z.object({ expectedVersion: version, commandId, ownerUserId: id }).strict();
