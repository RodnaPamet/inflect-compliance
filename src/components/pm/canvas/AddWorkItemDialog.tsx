'use client';

/**
 * "Add work item" (Islestone module A30a; in Islestone's `CanvasItems.tsx`,
 * sub-phase 4.2c, same licensor; its owner decision 392): several items found
 * by key or title through the list route's own `q`, as `WorkItemPicker` finds
 * one, and placed at the middle of what the person is looking at.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { listQueryString } from '@/components/pm/work-items/data/list-filters';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { CANVAS_LIMITS } from '@/lib/pm/canvas/schema';
import type { WorkItemPage } from '@/lib/pm/work-items/types';

export function AddWorkItemDialog({ room, onPlace, onClose }: { room: number; onPlace: (ids: string[]) => void; onClose: () => void }) {
    const t = useTranslations('modules.pm');
    const [search, setSearch] = useState('');
    const [chosen, setChosen] = useState<ComboboxOption[]>([]);
    const { data, isLoading } = useTenantSWR<WorkItemPage>(`/pm/work-items?${listQueryString({ q: search }, { limit: '20' })}`);
    const options = useMemo(() => data?.items.map((i) => ({ value: i.id, label: `${i.key} ${i.title}` })), [data]);
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('pages.canvas.items.addTitle')}
            description={room > 0 ? t('pages.canvas.items.room', { limit: CANVAS_LIMITS.workItemShapes, room }) : t('pages.canvas.items.full', { limit: CANVAS_LIMITS.workItemShapes })}
            submitLabel={chosen.length > 0 ? t('pages.canvas.items.place', { count: chosen.length }) : t('pages.canvas.items.placeNone')}
            submitDisabled={chosen.length === 0}
            onSubmit={async () => {
                onPlace(chosen.map((o) => o.value));
                return null;
            }}
        >
            <FormField label={t('pages.canvas.items.find')}>
                <Combobox
                    id="pm-canvas-add-item"
                    multiple
                    selected={chosen}
                    setSelected={setChosen}
                    maxSelected={room}
                    options={isLoading && !data ? undefined : options}
                    onSearchChange={setSearch}
                    shouldFilter={false}
                    placeholder={t('workItems.detail.pickWorkItem')}
                    searchPlaceholder={t('workItems.detail.searchWorkItems')}
                    caret
                    buttonProps={{ 'aria-label': t('pages.canvas.items.find') }}
                />
            </FormField>
            {chosen.length > 0 && (
                <ul className="list-disc space-y-tight pl-6 text-sm text-content-default" aria-label={t('pages.canvas.items.chosen')}>
                    {chosen.map((o) => (
                        <li key={o.value}>{o.label}</li>
                    ))}
                </ul>
            )}
        </SettingsFormModal>
    );
}
