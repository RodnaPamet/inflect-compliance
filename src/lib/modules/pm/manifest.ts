/**
 * The PM module's manifest: Islestone, the project-management module (owner
 * decision 798; `docs/inflect-business/islestone-module.md`). Reached only by
 * grant (`src/lib/modules/gate.ts`); see `manifest-types.ts` for what each list
 * holds and the test that keeps it equal to disk.
 *
 * Empty in deploy 1 (pull request P2): the root is known to the gate and to
 * every reader, and nothing lives under it yet. The module runs its own work
 * engine (owner decision 799), so it never has a task page here.
 */
import type { GrantedModuleManifest } from '../manifest-types';
import { PM_ROLE_LAYER } from '../role-layers';
import { PM_PERMISSION_SCHEMA } from './contract/roles';

export const PM_MANIFEST: GrantedModuleManifest = {
    id: 'PM',
    owner: 'PM product lead',
    root: 'pm',
    home: 'pm',
    pages: [],
    apis: [],
    adminPages: [],
    adminApis: [],
    adminNavigation: [],
    orgPages: [],
    navigation: [],
    // Every key of the module's domains (P4): they come from a person's role
    // in the module (`roleLayer`), never from an inflect role.
    permissions: Object.entries(PM_PERMISSION_SCHEMA).flatMap(([domain, actions]) =>
        actions.map((action) => `${domain}.${action}`),
    ),
    roleLayer: PM_ROLE_LAYER,
    jobs: [],
    search: [],
    taskPage: null,
};
