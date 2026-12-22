'use client';

/**
 * A checklist's versions, read-only (Islestone module A33c; Islestone's
 * `ChecklistVersionsList.tsx`, its owner decision 468, same licensor): each saved
 * version with its name, counts and when it was saved, newest first.
 */
import { useTranslations } from 'next-intl';
import { useId } from 'react';

import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { useChecklistVersions } from './data/use-checklists';

export function ChecklistVersionsList({ checklistId }: { checklistId: string }) {
    const t = useTranslations('modules.pm.checklists.versions');
    const headingId = useId();
    const { data, error, isLoading } = useChecklistVersions(checklistId);
    return (
        <section aria-labelledby={headingId} className="space-y-tight">
            <Heading level={2} id={headingId}>
                {t('heading')}
            </Heading>
            <p className="text-sm text-content-muted">{t('description')}</p>
            {error ? (
                <p className="text-sm text-content-error">{t('loadFailed')}</p>
            ) : isLoading && !data ? (
                <p className="text-sm text-content-muted">{t('loading')}</p>
            ) : (
                <ul className="divide-y divide-border-subtle" data-testid="pm-checklist-versions">
                    {(data ?? []).map((v) => (
                        <li key={v.number} className="flex flex-wrap items-baseline justify-between gap-tight py-tight">
                            <span className="text-content-emphasis">{t('line', { number: v.number, name: v.name })}</span>
                            <span className="text-sm text-content-muted">
                                {t('counts', { sections: v.sectionCount, checks: v.checkCount })} · {formatDateTime(v.createdAt)}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </section>
    );
}
