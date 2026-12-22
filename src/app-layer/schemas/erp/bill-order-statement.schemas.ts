/**
 * HTTP contracts of stating that a supplier bill is not for goods on an order
 * (Inflect Business P25.3f). Bodies are strict: who stated it, or that it is
 * confirmed, in a body is a 400, never ignored.
 */
import { z } from 'zod';
import { ERP_BILL_ORDER_STATEMENT_CODES, ERP_BILL_STATEMENT_WORDS_MAX } from '@/lib/erp/bill-order-need';

export const ErpBillOrderStatementBody = z
    .object({
        reasonCode: z.enum(ERP_BILL_ORDER_STATEMENT_CODES),
        /** What OTHER means; refused beside any other reason. */
        note: z.string().max(ERP_BILL_STATEMENT_WORDS_MAX).nullish(),
        commandId: z.string().min(8).max(200),
    })
    .strict();

export const ErpBillOrderStatementConfirmBody = z.object({ expectedVersion: z.number().int().min(1) }).strict();
