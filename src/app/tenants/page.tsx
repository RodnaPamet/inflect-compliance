/**
 * /tenants — Tenant picker page (R-1 closure).
 *
 * Rendered when a user has >1 active tenant membership and needs to choose
 * which workspace to enter. Also handles the degenerate cases
 * (`directDestination`):
 *   1 membership              → that tenant's dashboard
 *   0 memberships, 1 org      → that organisation (#4690)
 *   0 memberships, 0 orgs     → /no-tenant
 *   0 memberships, >1 orgs    → the picker, listing the organisations
 * A picker with workspaces also lists the person's organisations.
 *
 * On an Infleqt Audit address only audit firms and their clients count, for
 * all of the above; a link leads to the rest in the main product.
 *
 * This page is listed in PUBLIC_PATH_PREFIXES in guard.ts so the
 * middleware tenant-access gate does not bounce the user trying to
 * reach the picker before an active tenant is set in the JWT.
 *
 * The membership list is queried directly from the DB, NOT read from
 * `session.user.memberships`: the JWT list is capped at
 * `MAX_JWT_MEMBERSHIPS` for cookie-size safety, but the picker is a
 * server component with no Edge constraint and must show EVERY
 * workspace the user belongs to.
 */
import { tenantRoleLabel } from '@/lib/edition/roles';
import { auth, signOut } from '@/auth';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { directDestination, readSignInDestinations, workspaceHome } from '@/lib/auth/sign-in-destinations';
import { auditDestinations, mainProductOrigin } from '@/lib/edition/audit-address';
import { SignOutForm } from '@/components/auth/SignOutForm';
import { Heading } from '@/components/ui/typography';

import { PickerRow } from './PickerRow';

export default async function TenantsPage() {
    const session = await auth();

    if (!session?.user?.id) {
        redirect('/login');
    }

    // Complete, authoritative lists — see the file header.
    const everywhere = await readSignInDestinations(
        session.user.id,
        session.user.ssoTenantId,
        session.user.entraGateDeniedTenantIds,
    );
    // An Infleqt Audit address offers audit firms and their clients only.
    const mainProduct = mainProductOrigin(await headers());
    const destinations = mainProduct === null ? everywhere : auditDestinations(everywhere);
    const direct = directDestination(destinations);
    if (direct) {
        redirect(direct);
    }
    const { workspaces, organizations } = destinations;
    const someOpenElsewhere =
        everywhere.workspaces.length + everywhere.organizations.length > workspaces.length + organizations.length;

    const t = await getTranslations('tenants');
    const tRoles = await getTranslations('roles');

    return (
        <main className="min-h-screen bg-bg-default flex items-center justify-center p-4">
            <div className="max-w-lg w-full">
                <div className="mb-8 text-center">
                    <Heading level={1} className="mb-2">
                        {workspaces.length > 0 ? t('chooseWorkspace') : t('chooseOrganization')}
                    </Heading>
                    <p className="text-content-muted">
                        {workspaces.length > 0 ? t('multipleWorkspaces') : t('multipleOrganizations')}
                    </p>
                </div>
                {workspaces.length > 0 && (
                    <section
                        aria-labelledby={organizations.length > 0 ? 'tenants-workspaces' : undefined}
                        className="flex flex-col gap-compact"
                    >
                        {organizations.length > 0 && (
                            <Heading level={2} id="tenants-workspaces" className="text-sm text-content-muted">
                                {t('workspacesHeading')}
                            </Heading>
                        )}
                        {workspaces.map((m) => (
                            // The name a person gave it; the slug can read like `acme-corp-mf3x9p`.
                            <PickerRow key={m.slug} href={workspaceHome(m)} name={m.name} detail={tenantRoleLabel(tRoles, m.edition ?? 'COMPLIANCE', m.role)} />
                        ))}
                    </section>
                )}
                {organizations.length > 0 && (
                    <section
                        aria-labelledby="tenants-organizations"
                        className={workspaces.length > 0 ? 'mt-6 flex flex-col gap-compact' : 'flex flex-col gap-compact'}
                    >
                        <Heading level={2} id="tenants-organizations" className="text-sm text-content-muted">
                            {t('organizationsHeading')}
                        </Heading>
                        {organizations.map((o) => (
                            <PickerRow key={o.slug} href={`/org/${o.slug}`} name={o.name} />
                        ))}
                    </section>
                )}
                {mainProduct !== null && someOpenElsewhere && (
                    <p className="mt-6 text-center text-sm text-content-muted">
                        <a href={`${mainProduct}/tenants`} className="underline hover:text-content-default">
                            {t('othersInMainProduct')}
                        </a>
                    </p>
                )}
                <div className="mt-6 text-center">
                    <SignOutForm
                        action={async () => {
                            'use server';
                            await signOut({ redirectTo: '/login' });
                        }}
                    >
                        <button
                            type="submit"
                            className="text-sm text-content-muted hover:text-content-default transition-colors"
                        >
                            {t('signOut')}
                        </button>
                    </SignOutForm>
                </div>
            </div>
        </main>
    );
}
