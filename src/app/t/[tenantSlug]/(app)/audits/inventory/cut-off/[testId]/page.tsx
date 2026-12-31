import { getTranslations } from 'next-intl/server';

import { ForbiddenPage } from '@/components/ForbiddenPage';
import { mayOpenInventory } from '../../load';
import { CutoffClient } from './CutoffClient';

export const dynamic = 'force-dynamic';

/** ONE CUT-OFF TEST (Infleqt Audit 7e): the documents near the period end, the day each really moved, and what the auditor makes of it. */
export default async function InventoryCutoffTestPage({ params }: { params: Promise<{ tenantSlug: string; testId: string }> }) {
    const { tenantSlug, testId } = await params;
    if (!(await mayOpenInventory(tenantSlug))) {
        const t = await getTranslations('auditInventory');
        return <ForbiddenPage title={t('accessTitle')} message={t('accessMessage')} />;
    }
    return <CutoffClient key={testId} tenantSlug={tenantSlug} testId={testId} />;
}
