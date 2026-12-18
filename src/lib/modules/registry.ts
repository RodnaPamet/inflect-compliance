/**
 * The module registry (Inflect Business P01.1): the four modules and the
 * platform they share, each registered once.
 *
 * Inflect Business is CRM plus ERP: two grants, no module of its own (D1).
 * GRC and Audit are the product as it is, tagged route by route in the
 * ownership map and gated by the edition. CRM and ERP are reached only by
 * grant, through `src/lib/modules/gate.ts`.
 *
 * Pure and client-safe.
 */
import { CRM_MANIFEST } from './crm/manifest';
import { ERP_MANIFEST } from './erp/manifest';
import { PM_MANIFEST } from './pm/manifest';
import { GRANTED_MODULE_ROOTS, type GrantedModuleId } from './gate';
import type { EditionModuleManifest, GrantedModuleManifest, ModuleId, PlatformManifest } from './manifest-types';

export const GRANTED_MODULE_MANIFESTS: Readonly<Record<GrantedModuleId, GrantedModuleManifest>> = {
    CRM: CRM_MANIFEST,
    ERP: ERP_MANIFEST,
    PM: PM_MANIFEST,
};

export const EDITION_MODULE_MANIFESTS: Readonly<Record<'GRC' | 'AUDIT', EditionModuleManifest>> = {
    GRC: { id: 'GRC', owner: 'GRC product lead', taggedIn: 'docs/inflect-business/ownership-map.json' },
    AUDIT: { id: 'AUDIT', owner: 'Audit product lead', taggedIn: 'docs/inflect-business/ownership-map.json' },
};

/** Registered once, used by every module (D8). */
export const PLATFORM_MANIFEST: PlatformManifest = {
    owner: 'Platform lead',
    services: [
        'identity',
        'membership-and-roles',
        'billing',
        'ui-kit',
        'translations',
        'storage',
        'notifications',
        'jobs',
        'search',
        'automation',
        'audit-log',
    ],
};

/** Every module, in the order the switcher lists them. */
export const MODULE_ORDER: readonly ModuleId[] = ['GRC', 'AUDIT', 'CRM', 'ERP', 'PM'];

/** The manifest of the granted module that owns `root`, if any. */
export function grantedManifestOfRoot(root: string): GrantedModuleManifest | null {
    const key = root.toLowerCase();
    if (!Object.prototype.hasOwnProperty.call(GRANTED_MODULE_ROOTS, key)) return null;
    return GRANTED_MODULE_MANIFESTS[GRANTED_MODULE_ROOTS[key as keyof typeof GRANTED_MODULE_ROOTS]];
}
