'use client';

/**
 * "Assign to Ana" from the ways to rebalance (Islestone module A21c;
 * Islestone's `components/workload/RebalanceAssign.tsx`, sub-phase 3.5, same
 * licensor; its owner decision 299): the item's assign picker with the person
 * already chosen, then the existing assign write (`useWorkItemMutations().
 * assign`, with `If-Match`; the permission, the field sets, the audit entry
 * and the bells are the route's). The person may choose someone else or
 * cancel; nothing is written until they confirm. A work-item write reads every
 * mounted workload read again, so the grid and the open week follow.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { useWorkItem } from '@/components/pm/work-items/data/use-work-item-collab';
import { useWorkItemMutations } from '@/components/pm/work-items/data/use-work-item-mutations';
import { AssigneePicker } from '@/components/pm/work-items/pickers';
import { FormField } from '@/components/ui/form-field';
import type { WorkloadRebalanceItem } from '@/lib/pm/workload/types';

import { useHoursText } from './use-hours-text';

export interface RebalanceAssignRequest {
    item: WorkloadRebalanceItem;
    userId: string;
}

export function RebalanceAssign({ request, onDone }: { request: RebalanceAssignRequest; onDone: () => void }) {
    const t = useTranslations('modules.pm.workload.rebalance');
    const hours = useHoursText();
    const { data: row, error } = useWorkItem(request.item.id);
    const mutations = useWorkItemMutations();
    const [assigneeId, setAssigneeId] = useState<string | null>(request.userId);
    const suggested = request.item.assignTo.find((a) => a.userId === request.userId);

    const submit = async (): Promise<string | null> => {
        if (!row || !assigneeId) return null;
        // A refusal is the write's own toast, as from the list and the item.
        await mutations.assign(row, assigneeId);
        return null;
    };

    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onDone()}
            title={t('assign.title', { key: request.item.key })}
            description={request.item.title}
            submitLabel={t('assign.confirm')}
            onSubmit={submit}
            submitDisabled={!row || !assigneeId || assigneeId === row.assigneeId}
        >
            {error && (
                <p role="alert" className="text-sm text-content-error">
                    {t('assign.loadFailed')}
                </p>
            )}
            {!row && !error && (
                <p className="text-sm text-content-muted" aria-busy="true">
                    {t('assign.loading', { key: request.item.key })}
                </p>
            )}
            {row && (
                <FormField label={t('assign.assignee')} description={suggested ? t('assign.hint', { name: suggested.name ?? t('someone'), hours: hours(suggested.freeMinutes) }) : undefined}>
                    <AssigneePicker id="pm-workload-rebalance-assignee" projectId={row.projectId} value={assigneeId} onChange={setAssigneeId} label={t('assign.assignee')} />
                </FormField>
            )}
        </SettingsFormModal>
    );
}
