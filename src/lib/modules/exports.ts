/**
 * The module owner-export registry (Inflect Business P12.2a).
 *
 * One exporter per module that has records to export, each the module's own
 * declaration (`src/lib/modules/<m>/exports.ts`, imported here through a seam
 * in `eslint-rules/module-boundaries.js`). Its one reader is the Platform owner
 * export (`src/app-layer/usecases/module-owner-export.ts`). A module that
 * declared none would answer that there is nothing to take; today every one
 * declares its own.
 */
import { CRM_EXPORTER } from './crm/exports';
import { ERP_EXPORTER } from './erp/exports';
import type { GrantedModuleId } from './gate';
import type { ModuleExporter } from './export-types';
import { PM_EXPORTER } from './pm/exports';

export const MODULE_EXPORTERS: Readonly<Record<GrantedModuleId, ModuleExporter | null>> = {
    CRM: CRM_EXPORTER,
    ERP: ERP_EXPORTER,
    PM: PM_EXPORTER,
};

/** The module's exporter, or `null` when it has none. */
export function moduleExporter(moduleId: GrantedModuleId): ModuleExporter | null {
    return MODULE_EXPORTERS[moduleId];
}
