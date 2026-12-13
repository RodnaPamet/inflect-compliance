/**
 * The CRM preview's synthetic accounts (Inflect Business P01.3).
 *
 * Every name is invented for the preview and labelled synthetic wherever it
 * is shown. No row is read from or written to a database, a provider or
 * another module: P01 proves navigation and the module gate, and the CRM
 * data model arrives with its own phase.
 */
export type CrmPreviewStatus = 'PROSPECT' | 'ACTIVE' | 'DORMANT';
export type CrmPreviewSegment = 'SME' | 'ENTERPRISE' | 'PUBLIC';

export interface CrmPreviewAccount {
    readonly id: string;
    readonly name: string;
    readonly segment: CrmPreviewSegment;
    /** ISO 3166-1 alpha-2. */
    readonly country: string;
    readonly status: CrmPreviewStatus;
    readonly openOpportunities: number;
    /** Euro, whole units. */
    readonly pipelineValueEur: number;
    /** ISO date. */
    readonly lastActivityAt: string;
}

export const CRM_PREVIEW_ACCOUNTS: readonly CrmPreviewAccount[] = [
    { id: 'crm-acc-01', name: 'Example Freight Ltd', segment: 'SME', country: 'BG', status: 'ACTIVE', openOpportunities: 2, pipelineValueEur: 18400, lastActivityAt: '2026-11-28' },
    { id: 'crm-acc-02', name: 'Sample Dairy Co-op', segment: 'SME', country: 'BG', status: 'PROSPECT', openOpportunities: 1, pipelineValueEur: 6200, lastActivityAt: '2026-12-02' },
    { id: 'crm-acc-03', name: 'Demo Retail Group', segment: 'ENTERPRISE', country: 'RO', status: 'ACTIVE', openOpportunities: 4, pipelineValueEur: 96000, lastActivityAt: '2026-12-08' },
    { id: 'crm-acc-04', name: 'Fixture Software EOOD', segment: 'SME', country: 'BG', status: 'DORMANT', openOpportunities: 0, pipelineValueEur: 0, lastActivityAt: '2026-06-14' },
    { id: 'crm-acc-05', name: 'Northvale Municipality (synthetic)', segment: 'PUBLIC', country: 'BG', status: 'PROSPECT', openOpportunities: 1, pipelineValueEur: 42000, lastActivityAt: '2026-11-19' },
    { id: 'crm-acc-06', name: 'Placeholder Clinic', segment: 'SME', country: 'GR', status: 'ACTIVE', openOpportunities: 1, pipelineValueEur: 9800, lastActivityAt: '2026-12-05' },
    { id: 'crm-acc-07', name: 'Mock Energy Holding', segment: 'ENTERPRISE', country: 'DE', status: 'ACTIVE', openOpportunities: 3, pipelineValueEur: 128500, lastActivityAt: '2026-12-10' },
    { id: 'crm-acc-08', name: 'Specimen Freight Forwarders', segment: 'SME', country: 'RO', status: 'DORMANT', openOpportunities: 0, pipelineValueEur: 0, lastActivityAt: '2026-04-30' },
    { id: 'crm-acc-09', name: 'Trial Hospitality Ltd', segment: 'SME', country: 'BG', status: 'PROSPECT', openOpportunities: 2, pipelineValueEur: 11300, lastActivityAt: '2026-12-01' },
    { id: 'crm-acc-10', name: 'Pilot Water Utility (synthetic)', segment: 'PUBLIC', country: 'AT', status: 'ACTIVE', openOpportunities: 1, pipelineValueEur: 57000, lastActivityAt: '2026-11-25' },
    { id: 'crm-acc-11', name: 'Dummy Textiles AD', segment: 'ENTERPRISE', country: 'BG', status: 'PROSPECT', openOpportunities: 2, pipelineValueEur: 73400, lastActivityAt: '2026-12-09' },
    { id: 'crm-acc-12', name: 'Model Bakery Chain', segment: 'SME', country: 'GR', status: 'ACTIVE', openOpportunities: 1, pipelineValueEur: 4700, lastActivityAt: '2026-11-30' },
];
