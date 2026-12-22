/**
 * Who does what with electrical design (Islestone module A34; Islestone's
 * `electrical.policies.ts`, sub-phases 4.6a and 4.6b, same licensor; its owner
 * decisions 411, 413 and 565), on the module's keys:
 *
 *   - the workspace's setting is read under `pm_admin.view` and changed under
 *     `pm_admin.manage`;
 *   - the equipment library is read by whoever reads pages (`pm_pages.view`: a
 *     canvas is a page, and the picker is one of its tools; an entry names a
 *     product, never a person) and changed under `pm_admin.manage`.
 *
 *   - an electrical design is offered in "New canvas", and its tools beside one,
 *     only while the setting is on (decision 411): whoever makes pages makes one,
 *     and a reader sees its panel read-only.
 *
 * The assertions ask the module gate first and audit a refusal (`assertPm`).
 */
import type { RequestContext } from '@/app-layer/types';
import { assertPm } from '@/app-layer/usecases/pm/policy';

type Viewer = Pick<RequestContext, 'appPermissions'>;

export const assertCanReadElectricalDesignSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'view'], 'TenantElectricalDesignSettings', ctx.tenantId);
export const assertCanManageElectricalDesignSettings = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage'], 'TenantElectricalDesignSettings', ctx.tenantId);

export const assertCanReadEquipmentLibrary = (ctx: RequestContext) => assertPm(ctx, ['pm_pages', 'view'], 'ElectricalEquipment', ctx.tenantId);
export const assertCanManageEquipmentLibrary = (ctx: RequestContext) => assertPm(ctx, ['pm_admin', 'manage'], 'ElectricalEquipment', ctx.tenantId);

/** May change the setting? What its settings page offers. */
export const mayManageElectricalDesignSettings = (ctx: Viewer): boolean => ctx.appPermissions.pm_admin.manage;
/** May add, change, import and delete the library's entries? What its settings page offers. */
export const mayManageEquipmentLibrary = (ctx: Viewer): boolean => ctx.appPermissions.pm_admin.manage;
