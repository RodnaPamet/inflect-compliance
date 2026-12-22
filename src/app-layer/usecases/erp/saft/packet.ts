/** STUB: replaced by the SAF_T build (P19). */
import { internal } from '@/lib/errors/types';
import type { FilingPacketService } from '../filing/packet-service';

const later = (): never => { throw internal('Not built yet.'); };

export const saftPacketService: FilingPacketService = {
    service: 'SAF_T', rulesOf: () => null, readSourceHash: async () => later(), buildStep: async () => later(),
    correctionBasis: later, handoffRefusal: () => null, fileOf: later,
};
