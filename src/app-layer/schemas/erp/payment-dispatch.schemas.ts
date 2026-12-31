/**
 * Request schemas for releasing a payment batch, what a bank said about a
 * payment and the bank match that settled it (Inflect Business P21.3).
 * Strict: anything not named here is a 400, never ignored.
 */
import { z } from 'zod';
import { ERP_LINE_REJECT_CODES, ERP_PAYMENT_CHANNELS } from '@/lib/erp/payments';
import { PAYMENT_PROVIDERS } from '@/lib/erp/payment-provider/contract';

const version = z.number().int().min(1);

export const ErpPaymentReleaseBody = z
    .object({ expectedVersion: version, channel: z.enum(ERP_PAYMENT_CHANNELS), provider: z.enum(PAYMENT_PROVIDERS).nullable().optional() })
    .strict();

/** Asking a provider what became of a batch takes no input. */
export const ErpPaymentRefreshBody = z.object({}).strict();

export const ErpPaymentNoticeBody = z
    .object({
        expectedVersion: version,
        state: z.enum(['ACCEPTED', 'REJECTED']),
        code: z.enum(ERP_LINE_REJECT_CODES).nullable().optional(),
        at: z.iso.datetime({ offset: true }),
        evidenceRef: z.string().min(3).max(200),
        commandId: z.string().min(8).max(200),
    })
    .strict();

export const ErpPaymentSettlementLinkBody = z.object({ expectedVersion: version, matchId: z.string().min(1).max(64) }).strict();
