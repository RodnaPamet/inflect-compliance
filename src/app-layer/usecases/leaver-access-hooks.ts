/**
 * Which kinds of key and link are a module's, and end with their maker's
 * membership. The dependency points from Platform to each module's declared
 * entry point (a SEAM in `eslint-rules/module-boundaries.js`). A module that
 * gains one adds its kind to `STOPPING_KINDS`, and `tsc` asks for it here.
 *
 * A function, because a module's use cases may import whoever imports this.
 */
import { crmLeaverAccess } from '@/lib/modules/crm/leaver-access';
import { pmLeaverAccess } from '@/lib/modules/pm/leaver-access';

export const leaverAccessHooks = () => ({ ...crmLeaverAccess, ...pmLeaverAccess });
