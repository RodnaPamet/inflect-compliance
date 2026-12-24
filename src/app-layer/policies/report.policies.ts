import type { RequestContext } from '../types';
import { forbidden } from '@/lib/errors/types';

/**
 * Opening the reports area: the coarse read tier AND `reports.view`.
 *
 * Asked at the reports routes and pages, not in the builders behind them
 * (`getSoA`, `generateReadinessReport`): an audit pack and a PDF compose those
 * for a caller admitted by their own key. The builders ask for the register
 * they read. An absent `appPermissions` honours the coarse check alone, as in
 * `control.policies.ts`.
 */
export function assertCanViewReports(ctx: RequestContext): void {
    if (!ctx.permissions.canRead || (ctx.appPermissions && ctx.appPermissions.reports?.view !== true)) {
        throw forbidden('You do not have permission to view reports.');
    }
}
