/**
 * /tenants/new-work-item — where the app's "New work item" shortcut leads
 * (Islestone module 8.5; `src/lib/app-manifest.ts`).
 *
 * The manifest is one for the whole product and cannot know a workspace, so this
 * page finds it: the workspaces of the person that hold the PM module in full.
 *   none   → the ordinary front door (`/tenants`), as if the app's icon was
 *            tapped: the shortcut also stands on the phone of somebody who has
 *            no module, and says nothing about one;
 *   one    → My Work there, with the dialog open;
 *   more   → which one, in the picker's rows.
 *
 * Asked here is the workspace, never the person's rights in it: My Work opens the
 * dialog only for somebody who may create work items, and the module's layout
 * sends a person without a seat to the workspace's own page.
 *
 * A path, not a query: the sign-in and the second factor bring the person back to
 * the path they asked for and drop what follows it.
 */
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { auth } from '@/auth';
import { Heading } from '@/components/ui/typography';
import { readSignInDestinations } from '@/lib/auth/sign-in-destinations';
import { isConfinedRole } from '@/lib/roles';
import { readModuleAccessByTenantIds } from '@/lib/server/module-grants.server';

import { PickerRow } from '../PickerRow';

const newWorkItemIn = (slug: string) => `/t/${slug}/pm?create=1`;

export default async function NewWorkItemPage() {
    const session = await auth();
    if (!session?.user?.id) redirect('/login');

    const { workspaces } = await readSignInDestinations(session.user.id, session.user.ssoTenantId, session.user.entraGateDeniedTenantIds);
    const access = await readModuleAccessByTenantIds(workspaces.map((w) => w.id));
    // An External auditor's and a Client's screens are their own; neither reaches a module.
    const open = workspaces.filter((w) => !isConfinedRole(w.role) && access.get(w.id)?.full.includes('PM'));
    if (open.length === 0) redirect('/tenants');
    if (open.length === 1) redirect(newWorkItemIn(open[0].slug));

    const t = await getTranslations('tenants');
    return (
        <main className="min-h-screen bg-bg-default flex items-center justify-center p-4">
            <div className="max-w-lg w-full">
                <div className="mb-8 text-center">
                    <Heading level={1} className="mb-2">
                        {t('chooseWorkspace')}
                    </Heading>
                    <p className="text-content-muted">{t('forNewWorkItem')}</p>
                </div>
                <div className="flex flex-col gap-compact">
                    {open.map((w) => (
                        <PickerRow key={w.slug} href={newWorkItemIn(w.slug)} name={w.name} />
                    ))}
                </div>
            </div>
        </main>
    );
}
