/**
 * What the PM intake pages read on the server (Islestone module A8;
 * Islestone's `intake-pages.server.ts`, same licensor): the request context
 * (`getTenantCtx`: membership, the workspace MFA gate and the module gate the
 * API asks) and the forms the person may send a request through. A reader
 * without `pm_projects.view`, or a form that is not open to them, is a 404.
 */
import { getTenantCtx } from '@/app-layer/context';
import { getOpenIntakeForm, listOpenIntakeForms } from '@/app-layer/usecases/pm/intake-form';
import type { OpenIntakeForm } from '@/lib/pm/intake/types';

import { orNotFound } from './work-item-pages.server';

export async function formsPageContext(tenantSlug: string): Promise<{ forms: OpenIntakeForm[] }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        return { forms: await listOpenIntakeForms(ctx) };
    });
}

export async function formPageContext(tenantSlug: string, formId: string): Promise<{ form: OpenIntakeForm }> {
    return orNotFound(async () => {
        const ctx = await getTenantCtx({ tenantSlug });
        return { form: await getOpenIntakeForm(ctx, formId) };
    });
}
