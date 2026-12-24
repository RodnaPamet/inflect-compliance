/**
 * ERP's published event contracts (Inflect Business P27), as CRM's are
 * (`src/lib/modules/crm/events.ts`). An event names a record by its id and says
 * nothing about it: no amount, no person, no kind of payment.
 *
 * Raise a contract's version when what a consumer may rely on changes; add a
 * contract for a new event. Never rename one or reuse a name.
 */
import type { ModuleEventContract } from '../event-contract-types';

export const ERP_EVENT_CONTRACTS: readonly ModuleEventContract[] = [
    {
        name: 'erp.effect.unconfirmed',
        version: 1,
        consumer: 'erp-unconfirmed-effect-watch',
        entityTypes: [
            'ErpPaymentDispatch', 'ErpPaymentInstruction', 'ErpFilingAttempt', 'ErpFilingObligation', 'ErpDeclarationAttempt',
            'ErpEmploymentSubmission', 'ErpRoutedSource', 'ErpLostEffect',
        ],
        summary: 'Something ERP sent, or may have sent, has no confirmed outcome. It may have happened: a consumer never sends it again.',
    },
    {
        name: 'erp.authority.changed',
        version: 1,
        consumer: 'erp-authority-check',
        entityTypes: ['ErpCutoverDomain', 'ErpIssuerRoute'],
        summary: "Who issues, pays, files, runs payroll or keeps stock for a company's books changed in one area, or its invoice issuer did.",
    },
];
