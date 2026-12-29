/**
 * /tenants/new-organization — where somebody creates an organization of their
 * own, which `POST /api/org` always allowed and no page did.
 *
 * It is linked from nowhere: an organization is what an audit firm is set up
 * from (docs/runbooks/infleqt-audit-first-firm.md, step 2.1), and that is done
 * by hand. The edge asks for a sign-in and an owed second factor first, as for
 * `/tenants/new-work-item`. An organization created here is an ordinary one;
 * only the platform operator turns it into an audit firm.
 */
import { redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { auth } from '@/auth';
import { Heading } from '@/components/ui/typography';

import { NewOrganizationForm } from './NewOrganizationForm';

export default async function NewOrganizationPage() {
    const session = await auth();
    if (!session?.user?.id) redirect('/login');

    const t = await getTranslations('tenants.newOrganization');
    return (
        <main className="min-h-screen bg-bg-default flex items-center justify-center p-4">
            <div className="max-w-lg w-full">
                <div className="mb-8 text-center">
                    <Heading level={1} className="mb-2">
                        {t('title')}
                    </Heading>
                    <p className="text-content-muted">{t('subtitle', { email: session.user.email ?? '' })}</p>
                </div>
                <NewOrganizationForm />
            </div>
        </main>
    );
}
