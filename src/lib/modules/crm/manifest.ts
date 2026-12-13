/**
 * The CRM module's manifest (Inflect Business P01.1). Reached only by grant
 * (`src/lib/modules/gate.ts`); see `manifest-types.ts` for what each list
 * holds and the test that keeps it equal to disk.
 */
import type { GrantedModuleManifest } from '../manifest-types';

export const CRM_MANIFEST: GrantedModuleManifest = {
    id: 'CRM',
    owner: 'CRM product lead',
    root: 'crm',
    home: 'crm',
    pages: [
        'crm',
        'crm/accounts',
        'crm/accounts/[accountId]',
        'crm/leads',
        'crm/leads/[leadId]',
        'crm/people/[personId]',
        'crm/search',
    ],
    apis: [
        'crm/access',
        'crm/accounts',
        'crm/accounts/[accountId]',
        'crm/accounts/[accountId]/identifiers',
        'crm/accounts/[accountId]/people',
        'crm/accounts/[accountId]/timeline',
        'crm/consent/eligibility',
        'crm/consent/withdrawals',
        'crm/forms',
        'crm/forms/[formId]',
        'crm/forms/[formId]/status',
        'crm/forms/[formId]/versions',
        'crm/identifiers/[identifierId]/verify',
        'crm/leads',
        'crm/leads/[leadId]',
        'crm/leads/[leadId]/assign',
        'crm/leads/[leadId]/convert',
        'crm/leads/[leadId]/disqualify',
        'crm/leads/[leadId]/matches',
        'crm/leads/[leadId]/qualify',
        'crm/leads/[leadId]/timeline',
        'crm/people',
        'crm/people/[personId]',
        'crm/people/[personId]/timeline',
        'crm/search',
    ],
    orgPages: ['crm'],
    navigation: [
        { href: 'crm', labelKey: 'crm.nav.home' },
        { href: 'crm/leads', labelKey: 'crm.nav.leads' },
        { href: 'crm/accounts', labelKey: 'crm.nav.accounts' },
        { href: 'crm/search', labelKey: 'crm.nav.search' },
    ],
    permissions: ['crm.view', 'crm.leads_manage', 'crm.accounts_manage', 'crm.team_manage', 'crm.import', 'crm.forms_manage'],
    jobs: [],
    search: [],
};
