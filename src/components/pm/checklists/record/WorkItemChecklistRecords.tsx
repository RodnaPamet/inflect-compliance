'use client';

/**
 * A work item's checklist records (Islestone module A33c; Islestone's
 * `WorkItemChecklistRecords.tsx`, its owner decisions 466 and 479, same licensor): the
 * records carried out against it, "Start a checklist record", and, for an item a failed
 * check opened, "Opened from" with its record. A viewer who may not read checklists sees
 * only how many there are. Shown only when there is something to show or to start.
 */
import { useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { useId, useState } from 'react';

import Link from '@/components/pm/links';
import { Button } from '@/components/ui/button';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { recordPage } from '@/lib/pm/checklists/record-types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { useWorkItemChecklistRecords } from '../data/use-checklist-record';

// Its pickers and reads load when it is first opened: most items never start a record.
const StartChecklistRecordDialog = dynamic(() => import('./StartChecklistRecordDialog').then((m) => m.StartChecklistRecordDialog), { ssr: false });

export function WorkItemChecklistRecords({ workItemId, project }: { workItemId: string; project: { id: string; name: string; keyPrefix: string } | null }) {
    const t = useTranslations('modules.pm.checklists.item');
    const tStatus = useTranslations('modules.pm.checklists.record');
    const tenantHref = useTenantHref();
    const headingId = useId();
    const [starting, setStarting] = useState(false);
    const { data } = useWorkItemChecklistRecords(workItemId);
    if (!data) return null;
    const mayStart = data.viewer.start && project !== null;
    if (data.records.length === 0 && data.hidden === 0 && !data.openedFrom && !mayStart) return null;
    return (
        <section aria-labelledby={headingId} className="space-y-tight" data-testid="pm-item-checklist-records">
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <Heading level={3} as="h2" id={headingId}>
                    {t('heading')}
                </Heading>
                {mayStart && <Button variant="secondary" size="sm" text={t('start')} onClick={() => setStarting(true)} />}
            </div>
            {data.openedFrom && (
                <p className="text-sm text-content-default" data-testid="pm-item-opened-from">
                    {t('openedFrom')}{' '}
                    <Link className="text-content-emphasis underline" href={tenantHref(recordPage(data.openedFrom.recordId))}>
                        {t('openedFromLine', { check: data.openedFrom.checkTitle, checklist: data.openedFrom.checklistName })}
                    </Link>
                </p>
            )}
            {data.records.length > 0 && (
                <ul className="space-y-tight">
                    {data.records.map((w) => (
                        <li key={w.id} className="text-sm text-content-default">
                            <Link className="text-content-emphasis underline" href={tenantHref(recordPage(w.id))}>
                                {w.name ? `${w.checklistName}: ${w.name}` : w.checklistName}
                            </Link>{' '}
                            {t('line', { status: tStatus(`status.${w.status}`), recorded: w.counts.recorded, checks: w.counts.checks, when: formatDateTime(w.startedAt) })}
                        </li>
                    ))}
                </ul>
            )}
            {data.records.length === 0 && data.hidden === 0 && !data.openedFrom && <p className="text-sm text-content-muted">{t('none')}</p>}
            {data.hidden > 0 && <p className="text-sm text-content-muted">{t('hidden', { count: data.hidden })}</p>}
            {starting && project && (
                <StartChecklistRecordDialog open onOpenChange={setStarting} projects={[project]} projectId={project.id} workItemId={workItemId} />
            )}
        </section>
    );
}
