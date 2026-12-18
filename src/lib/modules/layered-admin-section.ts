/**
 * A role-layered module's section of the admin console (owner decision 822;
 * the Islestone module map, section 5, "`requirePermission` and the edge").
 *
 * The edge admits `admin/**` by inflect's BUILT-IN role, OWNER or ADMIN, and
 * the admin layout shows a page by the same rule. A module that declares a
 * role layer (today PM) is configured by its own Admins (`pm_admin.*`), who
 * may be inflect EDITORs or READERs. So a path the module gate classifies as
 * that module's admin section (`admin/pm`, `admin/pm-…`) is left by the edge
 * and the layout to its handler or page, which asks the module's key. The
 * module gate still applies first: a workspace that does not hold the module
 * reaches none of it.
 *
 * Pure and edge-safe: the middleware and a client layout both read it.
 */
import { classifyModulePath, type GrantedModuleId } from './gate';
import { MODULE_ROLE_LAYERS } from './role-layers';

/** The layered module whose admin section `pathname` is in, or `null`. */
export function layeredModuleAdminSectionOf(pathname: string): GrantedModuleId | null {
    const path = classifyModulePath(pathname);
    if (path.kind !== 'module' || !path.adminSection) return null;
    return MODULE_ROLE_LAYERS[path.module] ? path.module : null;
}
