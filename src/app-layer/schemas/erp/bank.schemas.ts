/**
 * Request schemas for bank accounts, statement files and lines in review
 * (Inflect Business P20.1). Strict: anything not named here is a 400, never
 * ignored. Balances are signed decimal text.
 */
import { z } from 'zod';
import {
    BANK_FILE_AMOUNT_STYLES,
    BANK_FILE_COLUMNS,
    BANK_FILE_DATE_FORMATS,
    BANK_FILE_DELIMITERS,
    BANK_FILE_ENCODINGS,
} from '@/lib/erp/bank-file';
import { BANK_REJECTION_CODES, BANK_TARGET_KINDS, BANK_UNMATCH_CODES } from '@/lib/erp/bank-matching';

/** The largest statement upload, form fields included. */
export const ERP_BANK_UPLOAD_MAX_BYTES = 2 * 1024 * 1024 + 64 * 1024;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const id = z.string().min(1).max(64);
const label = z.string().min(1).max(80);
const commandId = z.string().min(8).max(200);
const version = z.number().int().min(1);
const balance = z.string().min(1).max(24);

export const ErpBankAccountBody = z
    .object({
        label,
        identifierKind: z.enum(['IBAN', 'LOCAL']),
        identifier: z.string().min(4).max(64),
        currency: z.string().length(3),
        ledgerAccountCode: z.string().min(1).max(32),
    })
    .strict();

export const ErpBankAccountChangeBody = z
    .object({ expectedVersion: version, label: label.optional(), close: z.literal(true).optional(), reopen: z.literal(true).optional() })
    .strict();

/** `expectedVersion` 0: nobody has changed the setting yet. */
export const ErpBankApprovalSettingBody = z.object({ onePersonMayDecide: z.boolean(), expectedVersion: z.number().int().min(0) }).strict();

export const ErpBankAccountsQuery = z
    .object({ includeClosed: z.enum(['true', 'false']).transform((v) => v === 'true').optional() })
    .strict();

export const ErpBankMappingBody = z
    .object({
        delimiter: z.enum(BANK_FILE_DELIMITERS),
        encoding: z.enum(BANK_FILE_ENCODINGS),
        headerLine: z.number().int().min(1).max(50),
        dateFormat: z.enum(BANK_FILE_DATE_FORMATS),
        decimalSeparator: z.enum(['.', ',']),
        amountStyle: z.enum(BANK_FILE_AMOUNT_STYLES),
        debitIndicator: z.string().min(1).max(40).optional(),
        columns: z.partialRecord(z.enum(BANK_FILE_COLUMNS), z.string().min(1).max(120)),
    })
    .strict();

export const ErpBankProfileBody = z.object({ label, mapping: ErpBankMappingBody }).strict();

export const ErpBankProfileChangeBody = z
    .object({ expectedVersion: version, label: label.optional(), mapping: ErpBankMappingBody.optional(), archive: z.literal(true).optional() })
    .strict();

/** The fields beside the file of a statement upload. */
export const ErpBankStatementFields = z
    .object({
        commandId,
        profileId: id,
        periodFrom: day,
        periodTo: day,
        opening: balance,
        closing: balance,
        /** `true` answers with what the import would record and writes nothing. */
        preview: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    })
    .strict();

export const ErpBankPageQuery = z.object({ limit: z.coerce.number().int().min(1).max(100).optional(), cursor: id.optional() }).strict();

export const ErpBankStatementQuery = z
    .object({ limit: z.coerce.number().int().min(1).max(100).optional(), afterLine: z.coerce.number().int().min(0).max(5000).optional() })
    .strict();

export const ErpBankLineDecisionBody = z
    .object({
        decision: z.enum(['SAME', 'DISTINCT']),
        movementId: id.optional(),
        /** For DISTINCT: the look-alike transactions the person compared it with. */
        seenMovementIds: z.array(id).max(1000).optional(),
    })
    .strict();

/** The transaction it repeats, or null to count it on its own again. */
export const ErpBankDuplicateBody = z.object({ duplicateOfMovementId: id.nullable() }).strict();

export const ErpBankFeedBody = z.object({ provider: z.enum(['SYNTHETIC']), consentReference: z.string().min(1).max(120), consentExpiresOn: day }).strict();

export const ErpBankFeedPauseBody = z.object({ expectedVersion: version, paused: z.boolean() }).strict();

export const ErpBankFeedRevokeBody = z.object({ expectedVersion: version }).strict();

export const ErpBankFeedSettleBody = z
    .object({ expectedVersion: version, action: z.enum(['ROLL_BACK', 'ACCEPT_GAP']), checkpointId: id.nullable().optional() })
    .strict();

export const ErpBankMovementsQuery = z
    .object({ bankAccountId: id.optional(), state: z.enum(['OPEN', 'ALL']).optional(), limit: z.coerce.number().int().min(1).max(100).optional(), cursor: id.optional() })
    .strict();

export const ErpBankMatchesQuery = z
    .object({
        status: z.enum(['PROPOSED', 'APPROVED', 'REJECTED', 'UNMATCH_REQUESTED', 'UNMATCHED', 'RETURNED']).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
        cursor: id.optional(),
    })
    .strict();

const matchMovement = z.object({ movementId: id, amount: balance.optional(), rate: z.string().min(1).max(20).optional() }).strict();
const matchTarget = z
    .object({
        kind: z.enum(BANK_TARGET_KINDS),
        amount: balance.optional(),
        openItemId: id.optional(),
        customerId: id.optional(),
        supplierId: id.optional(),
        accountCode: z.string().min(1).max(32).optional(),
        documentRef: z.string().max(60).nullable().optional(),
        returnsMatchId: id.optional(),
    })
    .strict();

export const ErpBankMatchBody = z
    .object({
        commandId,
        movements: z.array(matchMovement).min(1).max(100),
        targets: z.array(matchTarget).max(100),
        entryDay: day.optional(),
        fiscalReceiptRef: z.string().max(60).nullable().optional(),
        note: z.string().max(1000).nullable().optional(),
    })
    .strict();

export const ErpBankMatchRejectBody = z.object({ expectedVersion: version, rejectionCode: z.enum(BANK_REJECTION_CODES) }).strict();

export const ErpBankMatchApproveBody = z.object({ expectedVersion: version }).strict();

export const ErpBankUnmatchBody = z.object({ expectedVersion: version, unmatchCode: z.enum(BANK_UNMATCH_CODES), unmatchDay: day }).strict();

export const ErpBankUnmatchDecisionBody = z.object({ expectedVersion: version, decision: z.enum(['APPROVE', 'DECLINE']) }).strict();

export const ErpBankReconciliationQuery = z.object({ statementId: id.optional(), closingRate: z.string().min(1).max(20).optional() }).strict();

export const ErpBankOverviewQuery = z.object({ asOfDay: day.optional() }).strict();
