import { getTranslations } from 'next-intl/server';

import { ChecklistRecordsList } from '@/components/pm/checklists/record/ChecklistRecordsList';
import { recordsPageContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * The PM Checklists page's Records tab (Islestone module A33c; Islestone's
 * `/checklists/records`, its owner decision 479): every visible project's records,
 * newest first, each opening its page. "Checklist record" starts one only for a viewer
 * who holds `pm_checklists.record`.
 */
export default async function PmChecklistRecordsPage({ params }: { params: Promise<{ tenantSlug: string }> }) {
    const { tenantSlug } = await params;
    const { projects, canStart } = await recordsPageContext(tenantSlug);
    const t = await getTranslations('modules.pm.checklists.records');
    return <ChecklistRecordsList title={t('title')} description={t('description')} tabsBase="/pm/checklists" projects={projects} canStart={canStart} back={{ smart: true }} />;
}
