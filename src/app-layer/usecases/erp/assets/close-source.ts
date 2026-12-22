/** What the fixed-asset register answers a month's close (Inflect Business P18.1). */
import type { PrismaTx } from '@/lib/db-context';
import type { CloseSourceReading } from '@/lib/erp/close/contract';
import { internal } from '@/lib/errors/types';

export async function readFixedAssetsCloseSourceInTx(
    _db: PrismaTx, _tenantId: string, _bookId: string, _periodCode: string,
): Promise<CloseSourceReading> {
    throw internal('not built');
}
