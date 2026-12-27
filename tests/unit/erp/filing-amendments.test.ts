/**
 * Which settled packet a correction starts from, and how it is counted (P19).
 *
 * The law lets one correction replace a filed return. When НАП rejects that
 * correction and its replacement is accepted, the one correction is taken: a
 * count that looked only at the packet's own basis would offer it again.
 */
import { amendmentOf } from '@/app-layer/usecases/erp/filing/amendments';
import type { FilingPacketService } from '@/app-layer/usecases/erp/filing/packet-service';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../helpers/make-context';

type Settled = { id: string; settledOutcome: string; amendsPacketId: string | null; amendmentBasis: string | null };

const counted = jest.fn((_label: string, _today: string, corrections: number) => (corrections === 0 ? 'STATUTORY_CORRECTION' : 'WRITTEN_NOTICE'));
const service = { service: 'NAP_CIT_ANNUAL', correctionBasis: counted } as unknown as FilingPacketService;
const correct = (settled: Settled[], corrects?: string) =>
    amendmentOf({ erpFilingPacket: { findMany: async () => settled } } as unknown as PrismaTx, makeRequestContext('OWNER'), 'b1', service, '2026', corrects, '2027-07-01');

const FIRST: Settled = { id: 'p1', settledOutcome: 'ACCEPTED', amendsPacketId: null, amendmentBasis: null };
const REJECTED: Settled = { id: 'p2', settledOutcome: 'REJECTED', amendsPacketId: 'p1', amendmentBasis: 'STATUTORY_CORRECTION' };
const REPLACEMENT: Settled = { id: 'p3', settledOutcome: 'ACCEPTED', amendsPacketId: 'p2', amendmentBasis: 'REJECTED_BY_AUTHORITY' };

describe('the packet a correction starts from', () => {
    it('takes nothing for a first filing, and refuses to correct what was never filed', async () => {
        await expect(correct([])).resolves.toEqual({});
        await expect(correct([], 'p1')).rejects.toMatchObject({ details: { reason: 'ERP_FILING_NOTHING_TO_CORRECT' } });
    });

    it('replaces a rejected filing without asking, and an accepted one only when a person names it', async () => {
        await expect(correct([REJECTED, FIRST])).resolves.toEqual({ amendsPacketId: 'p2', amendmentBasis: 'REJECTED_BY_AUTHORITY' });
        await expect(correct([FIRST])).rejects.toMatchObject({ details: { reason: 'ERP_FILING_ALREADY_ACCEPTED' } });
        await expect(correct([FIRST], 'p1')).resolves.toEqual({ amendsPacketId: 'p1', amendmentBasis: 'STATUTORY_CORRECTION' });
    });

    it('counts a correction accepted after a rejection as the one the law allows', async () => {
        await expect(correct([REPLACEMENT, REJECTED, FIRST], 'p3')).resolves.toEqual({ amendsPacketId: 'p3', amendmentBasis: 'WRITTEN_NOTICE' });
        expect(counted).toHaveBeenLastCalledWith('2026', '2027-07-01', 1);
    });
});
