/**
 * The modules that answer for a one-person export (F4): each module's declared
 * exporter, by the module it belongs to. The dependency points from Platform
 * to each module's entry point (a SEAM in `eslint-rules/module-boundaries.js`).
 * A module that holds records about people adds its exporter here.
 *
 * A function, because a module's use cases may import whoever imports this.
 */
import type { GrantedModuleId } from '@/lib/modules/gate';
import type { ModulePersonExporter } from './person-export-types';
import { crmPersonExporter } from '@/lib/modules/crm/person-export';
import { erpPersonExporter } from '@/lib/modules/erp/person-export';
import { pmPersonExporter } from '@/lib/modules/pm/person-export';

export const personExportHooks = (): Partial<Readonly<Record<GrantedModuleId, ModulePersonExporter>>> => ({
    CRM: crmPersonExporter,
    ERP: erpPersonExporter,
    PM: pmPersonExporter,
});
