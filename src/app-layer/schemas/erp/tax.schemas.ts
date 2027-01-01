/**
 * Request schemas for ERP's VAT and VIES preparation (Inflect Business P17).
 * Strict: a `tenantId`, a status, a hash of a file or a signing credential in
 * a body is a 400, never ignored. Amounts are decimal text.
 */
import { z } from 'zod';
import { ERP_PROTOCOL_GROUNDS, ERP_PROTOCOL_VOID_CODES } from '@/lib/erp/protocols';
import { parseSignedMinor } from '@/lib/erp/ledger';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const moment = z.string().datetime({ offset: true });
const periodCode = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const id = z.string().min(1).max(64);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const code = z.string().min(1).max(40);
const ref = z.string().min(1).max(120);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const service = z.enum(['VAT_RETURN', 'VIES_RETURN']);
const deduction = z.enum(['FULL', 'PARTIAL', 'NONE']);
const limit = z.coerce.number().int().min(1).max(200).optional();

/** Decimal text, a leading minus allowed, as whole cents. */
const amountMinor = z.string().min(1).max(24).transform((text, issue) => {
    const minor = parseSignedMinor(text);
    if (minor === null) {
        issue.addIssue({ code: 'custom', message: 'An amount is written like 1234.56.' });
        return z.NEVER;
    }
    return minor;
});

export const ErpTaxBookQuery = z.object({ bookId: id }).strict();
export const ErpTaxPeriodQuery = z.object({ bookId: id, periodCode }).strict();

export const ErpTaxRulesReviewBody = z
    .object({ bookId: id, periodCode, rulesetHash: sha256, reviewOutcome: z.enum(['APPROVED', 'REFUSED']), opinionRef: ref })
    .strict();

/** `expectedRevision` is the setting read: 0 while nobody has set one. */
export const ErpTaxApproverSettingBody = z
    .object({ bookId: id, secondApprover: z.boolean(), expectedRevision: z.number().int().min(0) })
    .strict();

export const ErpTaxCoefficientBody = z
    .object({ bookId: id, taxYear: z.number().int().min(2025).max(2100), coefficientBp: z.number().int().min(0).max(10000), calculationRef: ref })
    .strict();

export const ErpTaxFilerBody = z
    .object({
        bookId: id,
        expectedRevision: z.number().int().min(0),
        filer: z
            .object({
                legalName: z.string().min(1).max(200),
                address: z.string().min(1).max(300),
                submitterId: z.string().min(1).max(20),
                submitterName: z.string().min(1).max(200),
                submitterCity: z.string().min(1).max(100),
                submitterPostcode: z.string().min(1).max(10),
                submitterAddress: z.string().min(1).max(300),
                submitterCapacity: z.enum(['A', 'R']),
            })
            .strict(),
    })
    .strict();

export const ErpTaxEntryListQuery = z
    .object({
        bookId: id,
        periodCode: periodCode.optional(),
        status: z.enum(['INCLUDED', 'HELD', 'BLOCKED', 'EXCLUDED', 'SUPERSEDED']).optional(),
        cursor: id.optional(),
        limit,
    })
    .strict();

const manual = z
    .object({
        register: z.enum(['SALES', 'PURCHASES']),
        documentCode: z.string().regex(/^\d{2}$/),
        documentNumber: z.string().min(1).max(20),
        documentDay: day,
        taxPointDay: day,
        counterparty: z
            .object({
                vatNumber: z.string().max(20).nullable().optional(),
                companyNumber: z.string().max(20).nullable().optional(),
                legalName: z.string().min(1).max(200),
                countryCode: z.string().regex(/^[A-Z]{2}$/),
            })
            .strict(),
        lines: z
            .array(z.object({ taxCode: code, base: amountMinor, vat: amountMinor, deduction: deduction.nullable().optional() }).strict())
            .min(1)
            .max(50),
    })
    .strict()
    .transform(({ lines, ...rest }) => ({
        ...rest, lines: lines.map(({ base, vat, ...line }) => ({ ...line, baseMinor: base, vatMinor: vat })),
    }));

export const ErpTaxEntryBody = z
    .object({
        bookId: id,
        commandId,
        sourceKind: z.enum(['SALES_DOCUMENT', 'SUPPLIER_BILL', 'MANUAL']),
        sourceId: id.optional(),
        decision: z.enum(['INCLUDE', 'EXCLUDE', 'UNSUPPORTED']),
        periodCode: periodCode.optional(),
        subject: z.string().max(200).optional(),
        lines: z
            .array(z.object({ lineNo: z.number().int().min(1).max(500), taxCode: code, deduction: deduction.nullable().optional() }).strict())
            .max(500)
            .optional(),
        evidenceCodes: z.array(code).max(10).optional(),
        supportRef: ref.optional(),
        numberProofRef: ref.optional(),
        protocolNumber: z.string().min(1).max(20).optional(),
        protocolDay: day.optional(),
        taxPointDay: day.optional(),
        exclusionCode: code.optional(),
        unsupportedCode: code.optional(),
        manual: manual.optional(),
    })
    .strict();

export const ErpTaxEntryDecisionBody = z
    .object({
        expectedVersion: version,
        outcome: z.enum(['ACCEPT', 'DECLINE']),
        correctionBasis: z.enum(['DISCOVERY_PERIOD', 'REPLACE_BEFORE_DEADLINE', 'WRITTEN_NOTICE']).optional(),
        periodCode: periodCode.optional(),
    })
    .strict();

export const ErpTaxPackageListQuery = z
    .object({
        bookId: id,
        service: service.optional(),
        periodCode: periodCode.optional(),
        status: z.enum(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'RECEIVED', 'ACCEPTED', 'REJECTED', 'WITHDRAWN', 'INVALIDATED']).optional(),
        cursor: id.optional(),
        limit,
    })
    .strict();

export const ErpTaxPackageBody = z
    .object({
        bookId: id,
        service,
        periodCode,
        settlement: z
            .object({ offset: amountMinor.optional(), refundRoute: z.enum(['80', '81', '82']).optional() })
            .strict()
            .transform(({ offset, refundRoute }) => ({ offsetMinor: offset, refundRoute }))
            .optional(),
        commandId,
    })
    .strict();

export const ErpTaxSignoffBody = z
    .object({
        expectedVersion: version,
        groupCode: code,
        /** The difference the person read, in cents: signing another figure is refused. */
        differenceMinor: z.number().int(),
        signoffCode: code,
        explanation: z.string().max(500).optional(),
    })
    .strict();

export const ErpTaxVersionBody = z.object({ expectedVersion: version }).strict();

export const ErpTaxPackageDecisionBody = z.object({ expectedVersion: version, outcome: z.enum(['APPROVE', 'RETURN']) }).strict();

export const ErpTaxWithdrawBody = z
    .object({ expectedVersion: version, code: z.enum(['SOURCE_CORRECTION', 'WRONG_PERIOD', 'NOT_SUBMITTED', 'OTHER']) })
    .strict();

const acquisition = z.enum(['PORTAL', 'EMAIL_NOTICE', 'PAPER']);

export const ErpTaxReceiptBody = z
    .object({ expectedVersion: version, incomingNumber: ref, receivedAt: moment, acquisition, noticeSha256: sha256.optional(), commandId })
    .strict();

export const ErpTaxProcessingBody = z
    .object({
        expectedVersion: version,
        outcome: z.enum(['ACCEPTED', 'REJECTED']),
        decidedAt: moment,
        acquisition,
        noticeSha256: sha256.optional(),
        rejectionCodes: z.array(ref).max(50).optional(),
        correctionDueDay: day.optional(),
        commandId,
    })
    .strict();

/** A self-charge protocol about a bill bought from abroad (ЗДДС чл. 117). Its number, base and tax are ERP's to give. */
export const ErpProtocolIssueBody = z
    .object({ commandId, billId: id, groundCode: z.enum(ERP_PROTOCOL_GROUNDS), supplyLabel: z.string().min(1).max(200), taxPointDay: day, protocolDay: day })
    .strict();
export const ErpProtocolVoidBody = z.object({ expectedVersion: version, voidCode: z.enum(ERP_PROTOCOL_VOID_CODES) }).strict();
export const ErpProtocolListQuery = z
    .object({ bookId: id, status: z.enum(['ISSUED', 'VOIDED']).optional(), billId: id.optional(), cursor: id.optional(), limit })
    .strict();
