/**
 * Which modules hold keys or links that end with their maker's membership.
 * Exhaustive over the granted modules, so a module added to the gate says here
 * whether it has any. The dependency points from Platform to each module's
 * declared entry point (a SEAM in `eslint-rules/module-boundaries.js`).
 */
import { crmLeaverAccessHook } from '@/lib/modules/crm/leaver-access';
import { pmLeaverAccessHook } from '@/lib/modules/pm/leaver-access';
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { LeaverAccessHook } from './leaver-access-types';

const LEAVER_ACCESS_HOOKS: Readonly<Record<GrantedModuleId, LeaverAccessHook | null>> = {
    CRM: crmLeaverAccessHook,
    ERP: null,
    PM: pmLeaverAccessHook,
};

export const leaverAccessHooks = (): LeaverAccessHook[] => Object.values(LEAVER_ACCESS_HOOKS).filter((h): h is LeaverAccessHook => h !== null);
