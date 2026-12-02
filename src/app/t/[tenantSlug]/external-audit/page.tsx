/**
 * The external-audit home (#6041, auditor step 12).
 *
 * An External auditor's screens have a frame of their own, beside the
 * product's `(app)` frame (owner decision 2026-12-02), and this is its home:
 * where the edge, `getTenantCtx` and the `(app)` layout send the role from
 * anywhere else in its workspace, and where sign-in lands it.
 *
 * Deploy 1 holds no data and reads none — nobody can hold the role until Step
 * 15, and the shared areas themselves are Step 14 (#6043). It says so, and
 * offers a sign-out, because this frame has no shell to carry one.
 */
import { getTranslations } from 'next-intl/server';
import { AppIcon } from '@/components/icons/AppIcon';
import { Heading } from '@/components/ui/typography';
import { Card } from '@/components/ui/card';
import { SignOutButton } from './SignOutButton';

export default async function ExternalAuditHomePage() {
    const t = await getTranslations('externalAudit');
    return (
        <main className="min-h-screen bg-bg-page flex items-center justify-center p-4">
            <Card elevation="floating" className="max-w-md w-full text-center">
                <AppIcon name="lock" size={40} className="mx-auto mb-4 text-content-muted" />
                <Heading level={1} className="mb-2">
                    {t('title')}
                </Heading>
                <p className="text-content-muted mb-6">{t('notYetShared')}</p>
                <SignOutButton />
            </Card>
        </main>
    );
}
