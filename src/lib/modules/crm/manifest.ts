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
    pages: [],
    apis: [],
    navigation: [],
    permissions: [],
    jobs: [],
    search: [],
};
