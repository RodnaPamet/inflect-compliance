/**
 * The ERP module's manifest (Inflect Business P01.1). Reached only by grant
 * (`src/lib/modules/gate.ts`); see `manifest-types.ts` for what each list
 * holds and the test that keeps it equal to disk.
 */
import type { GrantedModuleManifest } from '../manifest-types';

export const ERP_MANIFEST: GrantedModuleManifest = {
    id: 'ERP',
    owner: 'ERP product lead',
    root: 'erp',
    home: 'erp',
    pages: ['erp', 'erp/accounting'],
    apis: ['erp/access', 'erp/accounting'],
    orgPages: ['erp'],
    navigation: [
        { href: 'erp', labelKey: 'erp.nav.home' },
        { href: 'erp/accounting', labelKey: 'erp.nav.accounting' },
    ],
    permissions: [],
    jobs: [],
    search: [],
};
