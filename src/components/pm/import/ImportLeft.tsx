'use client';

/**
 * What an import will leave behind, said before it starts (Islestone module, part
 * f4): what the check counted, a line each; the columns and custom fields left, by
 * name and by how much they hold; and what a tracker's import never reads, which
 * nobody can count.
 */
import { useTranslations } from 'next-intl';

import type { ImportDryRunSummary, ImportLeftField, WorkImportDto } from '@/lib/pm/import/types';

/** What a dry run counts and leaves, in the order the page says it. */
const COUNTED = ['worklogs', 'votes', 'initiatives', 'trashed', 'reactions', 'external', 'comments', 'links', 'reporters', 'watchers', 'affectedVersions', 'environments', 'estimates', 'hidden', 'customUnread'] as const;
/** The left columns and custom fields named one by one, the fullest first; the rest are counted. */
const NAMED = 30;

export function ImportLeft({ kind, dryRun }: { kind: WorkImportDto['sourceKind']; dryRun: ImportDryRunSummary | null }) {
    const t = useTranslations('modules.pm.import.left');
    const counted = COUNTED.flatMap((what) => {
        const count = dryRun?.notImported?.[what] ?? 0;
        return count > 0 ? [{ what, count }] : [];
    });
    const fields = dryRun?.leftFields ?? [];
    const lines = counted.length + fields.length;
    if (lines === 0 && kind === 'CSV') return null;
    return (
        <div>
            <p className="text-sm font-medium" id="pm-import-left">
                {t('heading')}
            </p>
            {lines > 0 && (
                <ul className="list-disc pl-6 text-sm" aria-labelledby="pm-import-left">
                    {counted.map(({ what, count }) => (
                        <li key={what}>{t(what, { count })}</li>
                    ))}
                    {fields.slice(0, NAMED).map((f, i) => (
                        <LeftField key={i} field={f} />
                    ))}
                    {fields.length > NAMED && <li>{t('more', { count: fields.length - NAMED })}</li>}
                </ul>
            )}
            {kind !== 'CSV' && <p className="text-sm text-content-muted">{t(kind === 'JIRA' ? 'unreadJira' : 'unreadLinear')}</p>}
        </div>
    );
}

function LeftField({ field: { name, column, count } }: { field: ImportLeftField }) {
    const t = useTranslations('modules.pm.import.left');
    // A column with no header is called by its place.
    return <li>{column === null ? t('customField', { name: name ?? '', count }) : t('column', { column: name ?? String(column), count })}</li>;
}
