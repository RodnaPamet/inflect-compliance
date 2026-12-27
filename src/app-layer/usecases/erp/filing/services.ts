/** The services that have packets (Inflect Business P19). VAT returns and VIES statements keep their own (P17). */
import type { ErpPacketService } from '@/lib/erp/filing/contract';
import type { FilingPacketService } from './packet-service';
import { citPacketService } from '../cit/packet';
import { saftPacketService } from '../saft/packet';

const SERVICES: Readonly<Record<ErpPacketService, FilingPacketService>> = { CIT_ANNUAL_RETURN: citPacketService, SAF_T: saftPacketService };

export function packetServiceOf(service: string): FilingPacketService {
    return SERVICES[service as ErpPacketService];
}
