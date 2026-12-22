import { ChecklistRecordView } from '@/components/pm/checklists/record/ChecklistRecordView';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { recordPageContext } from '@/lib/pm/server/checklist-pages.server';

export const dynamic = 'force-dynamic';

/**
 * One checklist record (Islestone module A33c; Islestone's `/checklists/records/<id>`,
 * its owner decisions 469 to 478), built for a phone first: its checks by section, each
 * result saved as it is given, sign-offs and completion. Every button follows the read's
 * `viewer`, decided on the server. An unknown or invisible record is a 404.
 */
export default async function PmChecklistRecordPage({ params }: { params: Promise<{ tenantSlug: string; recordId: string }> }) {
    const { tenantSlug, recordId } = await params;
    const { record, config, workItemAffordances } = await recordPageContext(tenantSlug, recordId);
    const view = <ChecklistRecordView initial={record} hasWorkConfig={config !== null} back={{ smart: true }} />;
    return config ? <WorkConfigProvider config={config} affordances={workItemAffordances}>{view}</WorkConfigProvider> : view;
}
