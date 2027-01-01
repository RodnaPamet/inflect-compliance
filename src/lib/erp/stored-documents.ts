/**
 * What a sales document or a supplier bill keeps in a JSON column, read back
 * through the shape it was written in. A stored value in any other shape is a
 * fault of ours, so it is refused rather than read as if it were right. A field
 * a later layout adds passes through.
 */
import { z } from 'zod';
import { InternalError } from '@/lib/errors/types';
import type { BillLine } from './bills';
import { ERP_VAT_GROUNDS, type SaleLine } from './pricing';
import type { FrozenBuyer } from './sales';

const saleLines: z.ZodType<SaleLine[]> = z.array(z.looseObject({
    label: z.string(), netMinor: z.number().int(), vatRateBp: z.number().int(),
    quantity: z.string().optional(), unit: z.string().optional(), unitPrice: z.string().optional(), discountBp: z.number().int().optional(),
    ground: z.enum(ERP_VAT_GROUNDS).optional(),
}));
const billLines: z.ZodType<BillLine[]> = z.array(z.looseObject({ vatRateBp: z.number().int(), netMinor: z.number().int() }));
const buyer: z.ZodType<FrozenBuyer> = z.looseObject({
    customerNumber: z.number().int(), legalName: z.string(), partyKind: z.enum(['COMPANY', 'PERSON']), countryCode: z.string(),
    vatNumber: z.string().nullable(), companyNumber: z.string().nullable(), address: z.string().optional(),
});

/** A stored value in the shape it was written in. */
export function storedJson<T>(schema: z.ZodType<T>, value: unknown): T {
    const read = schema.safeParse(value);
    if (!read.success) throw new InternalError('A stored ERP record is not in the shape it was written in.');
    return read.data;
}

export const storedSaleLines = (value: unknown): SaleLine[] => storedJson(saleLines, value);
export const storedBillLines = (value: unknown): BillLine[] => storedJson(billLines, value);
export const storedBuyer = (value: unknown): FrozenBuyer => storedJson(buyer, value);
