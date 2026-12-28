/** What the inventory routes take (Infleqt Audit 7a). */
import { z } from 'zod';
import { LEDGER_LISTS_MAX, LEDGER_NOTE_MAX, LEDGER_TEXT_MAX } from '@/lib/audit-inventory/ledger';
import { REGISTER_LOOKS, REGISTER_ORDERS, REGISTER_SEARCH_MAX, readGroupChoice } from '@/lib/audit-inventory/register';

const id = z.string().min(1).max(64);
/** Postgres keeps no NUL. */
const plainText = (max: number) => z.string().max(max).refine((text) => !text.includes('\u0000'));

export const InventoryAuditQuerySchema = z.object({ auditId: id }).strict();
export const InventoryListQuerySchema = z.object({ datasetId: id }).strict();

export const InventoryItemsQuerySchema = z
    .object({
        datasetId: id,
        q: plainText(REGISTER_SEARCH_MAX).optional(),
        /** `=Tyres`, encoded, or `none`. */
        group: plainText(1_000)
            .refine((choice) => {
                const group = readGroupChoice(choice);
                return group === null || (group !== undefined && !group.includes('\u0000'));
            })
            .optional(),
        look: z.enum(REGISTER_LOOKS).optional(),
        order: z.enum(REGISTER_ORDERS).default('code'),
        /** By code, the last code shown; by value, how many were shown. */
        after: plainText(100).optional(),
        /** Search the names of a long list too, which can take seconds. */
        names: z.enum(['1']).optional(),
    })
    .strict()
    .refine(({ order, after }) => order === 'code' || after === undefined || /^\d{1,5}$/.test(after));
export type InventoryItemsQuery = z.infer<typeof InventoryItemsQuerySchema>;

export const InventoryItemQuerySchema = z.object({ datasetId: id, code: plainText(100).min(1) }).strict();

export const RecordLedgerBalanceSchema = z
    .object({
        auditId: id,
        /** The stock lists this one balance covers. */
        datasetIds: z.array(id).min(1).max(LEDGER_LISTS_MAX).refine((ids) => new Set(ids).size === ids.length),
        /** Decimal text with a point: `2512000.5`. */
        balance: z.string().regex(/^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,2})?$/),
        accounts: plainText(LEDGER_TEXT_MAX).refine((text) => text.trim() !== ''),
        readFrom: plainText(LEDGER_TEXT_MAX).refine((text) => text.trim() !== ''),
        note: plainText(LEDGER_NOTE_MAX).nullable().default(null),
        /** One for each thing the person records: the same request sent again records nothing more. */
        commandKey: z.string().min(8).max(64),
    })
    .strict();
export type RecordLedgerBalanceInput = z.infer<typeof RecordLedgerBalanceSchema>;
