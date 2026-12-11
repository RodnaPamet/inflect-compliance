/**
 * The Client's home (Infleqt Audit 2a, #6231): where the edge,
 * `getTenantCtx` and the `(app)` layout send the role from anywhere else in
 * its workspace, and where sign-in lands it.
 *
 * Deploy 1 holds no data and reads none: nobody can hold the role until 2c,
 * and the requests themselves are Phase 3. It says so.
 */
import { getTranslations } from 'next-intl/server';
import { Card } from '@/components/ui/card';
import { Heading } from '@/components/ui/typography';
import { loadClient } from './load';

export default async function ClientHomePage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    await loadClient(tenantSlug);
    const t = await getTranslations('clientArea');
    return (
        <Card className="mx-auto max-w-xl text-center">
            <Heading level={1} className="mb-2">
                {t('homeTitle')}
            </Heading>
            <p className="text-content-muted" id="client-area-nothing-yet">
                {t('nothingYet')}
            </p>
        </Card>
    );
}
