import { getTranslations } from 'next-intl/server';

import { FormsView } from '@/components/pm/intake/FormsView';
import { formsPageContext } from '@/lib/pm/server/intake-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM module's Forms (Islestone module A8; Islestone's `/forms`): the
 * forms a member may send a request through, for a reader of projects.
 */
export default async function PmFormsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { forms } = await formsPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.nav');
    return <FormsView title={t('forms')} initialForms={forms} />;
}
