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
    pages: ['crm', 'crm/accounts'],
    apis: ['crm/access', 'crm/accounts'],
    orgPages: ['crm'],
    navigation: [
        { href: 'crm', labelKey: 'crm.nav.home' },
        { href: 'crm/accounts', labelKey: 'crm.nav.accounts' },
    ],
    permissions: ['crm.view', 'crm.leads_manage', 'crm.accounts_manage', 'crm.team_manage', 'crm.import', 'crm.forms_manage'],
    jobs: [],
    search: [],
};
