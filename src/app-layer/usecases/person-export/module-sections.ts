/**
 * The modules' parts of a one-person export (F4 step 4): each module's
 * declared exporter (`usecases/person-export-hooks.ts`), each in a READ ONLY
 * transaction of the workspace that holds that module to read and nothing
 * more, as the owner's module export does. A module is read whether or not
 * the workspace still uses it: what it holds is held either way.
 *
 * The caller is a person holding `admin.compliance_dsar_manage`. Preparing and
 * releasing the export is a later step.
 *
 * @module app-layer/usecases/person-export/module-sections
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, runInTenantReadContext } from '@/lib/db-context';
import { forbidden, notFound } from '@/lib/errors/types';
import type { GrantedModuleId } from '@/lib/modules/gate';
import { assertActingAsPerson } from '@/app-layer/policies/person-only.policies';
import type { CollectedSection } from '@/lib/dsar-person-export/collect';
import { exportReadContext } from '../module-owner-export';
import { personExportHooks } from '../person-export-hooks';
import { personIdsOfRequest } from './platform-section';

const SECTION_TX_TIMEOUT_MS = 60_000;

export async function readModulePersonSections(
    ctx: RequestContext,
    requestId: string,
): Promise<Partial<Record<GrantedModuleId, CollectedSection>>> {
    assertActingAsPerson(ctx, 'Exporting what is held about a person');
    if (!ctx.appPermissions?.admin?.compliance_dsar_manage) {
        throw forbidden('Not permitted to manage the data-subject-request register.');
    }
    const person = await runInTenantContext(ctx, (db) => personIdsOfRequest(db, ctx, requestId));
    if (Object.keys(person).length === 0) throw notFound('The person this request names is no longer held.');
    const out: Partial<Record<GrantedModuleId, CollectedSection>> = {};
    const hooks = personExportHooks();
    for (const moduleId of Object.keys(hooks) as GrantedModuleId[]) {
        const exporter = hooks[moduleId];
        if (!exporter) continue;
        out[moduleId] = await runInTenantReadContext(
            exportReadContext(ctx, moduleId),
            (db) => exporter.read(db, ctx.tenantId, person),
            { timeout: SECTION_TX_TIMEOUT_MS },
        );
    }
    return out;
}
