'use client';

/**
 * A PM work item's sub-items (Islestone module A3; Islestone's
 * `SubItemsPanel.tsx`, same licensor): the list query under `parentId`, a
 * progress bar of how many are done, a checkbox that moves one to its team's
 * Done (or back to its Todo), and "Add sub-item" through the create dialog.
 */
import { Heading } from '@inflect/ui/components/ui/typography';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { TextButton } from '@/components/ui/text-link';
import type { WorkItemRow } from '@/lib/pm/work-items/types';

import { StateBadge } from '../badges';
import { useWorkConfig } from '../data/use-work-config';
import { useWorkItemList } from '../data/use-work-item-list';
import { useWorkItemMutations } from '../data/use-work-item-mutations';
import { NewWorkItemModal } from '../NewWorkItemModal';
import { isClosed } from '../presentation';

export function SubItemsPanel({ parent, canCreate, canEdit, onOpen }: { parent: WorkItemRow; canCreate: boolean; canEdit: boolean; onOpen: (row: WorkItemRow) => void }) {
    const t = useTranslations('modules.pm.workItems');
    const config = useWorkConfig();
    const mutations = useWorkItemMutations();
    const [creating, setCreating] = useState(false);
    const { items, error, hasMore, loadMore, isLoading } = useWorkItemList({ parentId: parent.id, order: 'manual' }, { limit: 100 });
    const done = items.filter((i) => i.stateCategory === 'DONE').length;
    const tick = (row: WorkItemRow, checked: boolean) => {
        const target = config.defaultStateOf(row.teamId, checked ? 'DONE' : 'UNSTARTED');
        if (target && target.id !== row.stateId) void mutations.setState(row, target.id);
    };
    return (
        <section aria-labelledby={`sub-items-${parent.id}`} className="space-y-default">
            <div className="flex items-center justify-between gap-tight">
                <Heading level={3} as="h2" id={`sub-items-${parent.id}`}>
                    {t('subItems.title')}
                </Heading>
                {canCreate && <Button id={`add-sub-item-${parent.id}`} variant="secondary" size="sm" text={t('subItems.add')} onClick={() => setCreating(true)} />}
            </div>
            {items.length > 0 && (
                <div>
                    <p className="text-xs text-content-muted">{t('subItems.progress', { done, total: items.length })}</p>
                    <div role="progressbar" aria-label={t('subItems.progressLabel')} aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done} className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-bg-subtle">
                        <div className="h-full bg-content-success" style={{ width: `${(done / items.length) * 100}%` }} />
                    </div>
                </div>
            )}
            {error && <p role="alert">{t('detail.loadFailed')}</p>}
            <ul className="space-y-tight" aria-label={t('subItems.title')}>
                {items.map((row) => (
                    <li key={row.id} className="flex items-center gap-tight text-sm">
                        <Checkbox
                            checked={row.stateCategory === 'DONE'}
                            disabled={!canEdit || (isClosed(row.stateCategory) && row.stateCategory !== 'DONE')}
                            aria-label={t('subItems.markDone', { key: row.key })}
                            onCheckedChange={(v) => tick(row, v === true)}
                        />
                        <TextButton className="min-w-0 flex-1 text-left font-normal" onClick={() => onOpen(row)}>
                            <span className="truncate">
                                <span className="text-content-muted">{row.key}</span> {row.title}
                            </span>
                        </TextButton>
                        <StateBadge name={config.stateById.get(row.stateId)?.name} category={row.stateCategory} />
                    </li>
                ))}
            </ul>
            {!isLoading && items.length === 0 && !error && <p className="text-sm text-content-muted">{t('subItems.empty')}</p>}
            {hasMore && <Button variant="ghost" size="sm" text={t('list.loadMore')} onClick={loadMore} />}
            <NewWorkItemModal open={creating} onOpenChange={setCreating} initial={{ projectId: parent.projectId, parentId: parent.id, parentKey: parent.key }} />
        </section>
    );
}
