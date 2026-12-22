/**
 * How each service takes a filing, one adapter per service (Inflect Business
 * P24). Pure and client-safe.
 *
 * НАП's declarations 1 and 6 are two services with their own numbers and
 * answers even when a person files them together, and НОИ is another authority
 * altogether. What is known of one is never taken as evidence of another.
 *
 * Every adapter hands a person the figures to enter, sign and file. НАП's API
 * still needs the signer's certificate for each file, and neither authority
 * publishes its addresses or answers, so no adapter names one (U17).
 *
 * @module lib/erp/declarations/adapters
 */
import { NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES } from '@/lib/erp/filing/adapters';
import type { AttemptService } from './contract';

export { NOT_SENT_CODES, RECEIPT_WITHDRAWN_CODES, SIGNING_REFUSED_CODES, UNCERTAIN_CODES };

export interface DeclarationAdapter {
    readonly service: AttemptService;
    /** Stored on every attempt, so what was followed can be read years later. */
    readonly adapterCode: string;
    readonly authority: 'NAP' | 'NOI';
    readonly channel: 'PORTAL_HANDOFF' | 'APPROVED_API';
    /** Whether the answer can take some of a file and refuse the rest. */
    readonly partial: boolean;
    /** How the service writes the codes of a refusal. Neither publishes a closed list. */
    readonly outcomeCode: RegExp;
}

const outcomeCode = /^[\p{L}\p{N}][\p{L}\p{N} ._:/#№-]{0,119}$/u;
export const DECLARATION_ADAPTERS: Readonly<Record<AttemptService, DeclarationAdapter>> = {
    NAP_D1: { service: 'NAP_D1', adapterCode: 'NAP_340_PORTAL/1', authority: 'NAP', channel: 'PORTAL_HANDOFF', partial: true, outcomeCode },
    NAP_D6: { service: 'NAP_D6', adapterCode: 'NAP_1937_PORTAL/1', authority: 'NAP', channel: 'PORTAL_HANDOFF', partial: false, outcomeCode },
    NOI_ANNEX_9: { service: 'NOI_ANNEX_9', adapterCode: 'NOI_ANNEX_9_PORTAL/1', authority: 'NOI', channel: 'PORTAL_HANDOFF', partial: false, outcomeCode },
    NOI_ANNEX_10: { service: 'NOI_ANNEX_10', adapterCode: 'NOI_ANNEX_10_PORTAL/1', authority: 'NOI', channel: 'PORTAL_HANDOFF', partial: false, outcomeCode },
};
