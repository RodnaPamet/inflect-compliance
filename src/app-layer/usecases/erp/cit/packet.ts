/** STUB: replaced by the CIT_ANNUAL_RETURN build (P19). */
import { internal } from '@/lib/errors/types';
import type { FilingPacketService } from '../filing/packet-service';

const later = (): never => { throw internal('Not built yet.'); };

export const citPacketService: FilingPacketService = {
    service: 'CIT_ANNUAL_RETURN', rulesOf: () => null, readSourceHash: async () => later(), buildStep: async () => later(),
    correctionBasis: later, handoffRefusal: () => null, fileOf: later,
};
