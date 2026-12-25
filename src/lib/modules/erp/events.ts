/**
 * ERP's published event contracts (Inflect Business, microservice enabler E1;
 * D16). Every event ERP appends to the module outbox is declared here, by name
 * and version, with the ERP job that consumes it and the models it may name.
 * The contract registry (`src/lib/modules/event-contracts.ts`) imports this
 * file, a seam in `eslint-rules/module-boundaries.js`; nothing else does.
 *
 * Raise a contract's version when what a consumer may rely on changes; add a
 * contract for a new event. Never rename one or reuse a name.
 */
import type { ModuleEventContract } from '../event-contract-types';

export const ERP_EVENT_CONTRACTS: readonly ModuleEventContract[] = [
    {
        name: 'erp.sales_document.answers_crm_request',
        version: 1,
        consumer: 'erp-crm-request-answer',
        entityTypes: ['ErpSalesDocument'],
        summary: 'An invoice ERP issued for a CRM invoice request was issued or voided; the consumer answers the request by value.',
    },
];
