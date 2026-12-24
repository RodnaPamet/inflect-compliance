/**
 * Request schemas for the records a former system hands over (Inflect Business
 * P27.1). Strict: a `tenantId`, a state or a person in a body is a 400, never
 * ignored. A row's content is read by the contract of its kind, in the usecase,
 * which names every field it cannot read.
 */
import { z } from 'zod';
import { MIGRATION_CURRENCIES, MIGRATION_KINDS, MIGRATION_ROWS_MAX, MIGRATION_STAGE_MAX, MIGRATION_WITHDRAW_CODES, SET_ASIDE_CODES } from '@/lib/erp/cutover/migration';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const version = z.number().int().min(1);
const rowKind = z.enum(MIGRATION_KINDS);
const accountCode = z.string().min(1).max(40).optional();

/** One kind of a pack, as a path segment. */
export const ErpMigrationKind = rowKind;

export const ErpMigrationPackCreateBody = z
    .object({
        commandId: z.string().min(8).max(200),
        sourceLabel: z.string().min(1).max(120),
        sourceExportedAt: z.string().datetime(),
        cutoverDay: day,
        sourceCurrency: z.enum(MIGRATION_CURRENCIES),
    })
    .strict();

export const ErpMigrationRowListQuery = z
    .object({
        rowKind,
        rowStatus: z.enum(['WAITING', 'LOADED', 'HELD', 'SET_ASIDE']).optional(),
        afterLine: z.coerce.number().int().min(0).max(MIGRATION_ROWS_MAX).optional(),
        limit: z.coerce.number().int().min(1).max(100).optional(),
    })
    .strict();

export const ErpMigrationStageBody = z
    .object({
        rowKind,
        fromLine: z.number().int().min(1).max(MIGRATION_ROWS_MAX),
        rows: z.array(z.object({ sourceId: z.string().max(200), content: z.record(z.string(), z.unknown()) }).strict()).min(1).max(MIGRATION_STAGE_MAX),
    })
    .strict();

export const ErpMigrationManifestQuery = z.object({ roundingAccountCode: accountCode, stockCounterAccountCode: accountCode }).strict();
export const ErpMigrationSignBody = z
    .object({ expectedVersion: version, manifestHash: z.string().regex(/^[0-9a-f]{64}$/), roundingAccountCode: accountCode, stockCounterAccountCode: accountCode })
    .strict();
export const ErpMigrationWithdrawBody = z.object({ expectedVersion: version, withdrawnCode: z.enum(MIGRATION_WITHDRAW_CODES) }).strict();
export const ErpMigrationVersionBody = z.object({ expectedVersion: version }).strict();
export const ErpMigrationAcceptBody = z
    .object({
        expectedVersion: version,
        confirmed: z.array(z.object({ rowKind, setAside: z.number().int().min(1).max(MIGRATION_ROWS_MAX) }).strict()).max(20).optional(),
    })
    .strict();
export const ErpMigrationEmptyBody = z.object({}).strict();
export const ErpMigrationLoadBody = z.object({ retryHeld: z.boolean().optional() }).strict();
export const ErpMigrationSetAsideBody = z.object({ code: z.enum(SET_ASIDE_CODES), targetId: z.string().min(1).max(64).optional() }).strict();
