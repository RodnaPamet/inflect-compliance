'use client';

/**
 * What an import's source recorded about an item (Islestone module A39e;
 * Islestone's `imported-changes.tsx`, sub-phase 5.5, same licensor; its owner
 * decision 730), under the item's Activity: "In Jira: Status from Open to Done ·
 * Ana · date", oldest first, a page of 100 at a time, and the key the item came
 * with. Read only: history from elsewhere, never this product's own record. Loaded
 * with the Activity tab, of an item whose detail says that an import brought it (#6904).
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { ImportedChangeDto } from '@/lib/pm/import/types';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';

import { itemPaths } from '../data/use-work-item-collab';

type SourceKind = NonNullable<ImportedChangeDto['sourceKind']>;
interface ImportedChangesPageData {
    changes: ImportedChangeDto[];
    next: string | null;
    source: { sourceKind: SourceKind; sourceKey: string | null } | null;
}

/** The sources' own names, the same in every language. */
const SOURCE_NAMES: Record<SourceKind, string> = { CSV: 'CSV', JIRA: 'Jira', LINEAR: 'Linear' };

function useImportedChanges(workItemId: string, after: string | null) {
    const path = itemPaths(workItemId).importedChanges;
    return useTenantSWR<ImportedChangesPageData>(after ? `${path}?after=${encodeURIComponent(after)}` : path);
}

export function ImportedChanges({ workItemId }: { workItemId: string }) {
    const t = useTranslations('modules.pm.workItems.imported');
    const { data } = useImportedChanges(workItemId, null);
    const [pages, setPages] = useState<string[]>([]);
    if (!data || (data.changes.length === 0 && !data.source)) return null;
    const { source } = data;
    const kind = source ? SOURCE_NAMES[source.sourceKind] : '';
    return (
        <section aria-labelledby={`imported-${workItemId}`} className="space-y-default">
            <Heading level={3} as="h2" id={`imported-${workItemId}`}>
                {t('heading')}
            </Heading>
            {source && <p className="text-sm text-content-muted">{source.sourceKey ? t('sourceKey', { kind, key: source.sourceKey }) : t('source', { kind })}</p>}
            {[null, ...pages].map((after, i, all) => (
                <ImportedChangesPage key={after ?? 'first'} workItemId={workItemId} after={after} onMore={i === all.length - 1 ? (next) => setPages((p) => [...p, next]) : undefined} />
            ))}
        </section>
    );
}

function ImportedChangesPage({ workItemId, after, onMore }: { workItemId: string; after: string | null; /** The last page shown offers the next. */ onMore?: (next: string) => void }) {
    const t = useTranslations('modules.pm.workItems.imported');
    const { data } = useImportedChanges(workItemId, after);
    if (!data || data.changes.length === 0) return null;
    const { next } = data;
    /** A source may say only that a field changed, as Linear does of a description. */
    const changeLine = ({ sourceKind, field, from, to }: ImportedChangeDto) => {
        const what = { kind: SOURCE_NAMES[sourceKind ?? 'CSV'], field };
        return from === null && to === null ? t('changed', what) : t('change', { ...what, from: from ?? t('empty'), to: to ?? t('empty') });
    };
    return (
        <>
            <ol className="space-y-tight" aria-label={t('heading')}>
                {data.changes.map((c) => (
                    <li key={c.id} className="text-sm text-content-default">
                        {changeLine(c)}
                        <span className="text-content-muted">
                            {' '}
                            · {c.who ?? t('someone')} · {formatDateTime(c.occurredAt)}
                        </span>
                    </li>
                ))}
            </ol>
            {next && onMore && <Button variant="secondary" size="sm" text={t('more')} onClick={() => onMore(next)} />}
        </>
    );
}
