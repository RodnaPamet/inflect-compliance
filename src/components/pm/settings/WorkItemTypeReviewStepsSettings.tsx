'use client';

/**
 * The PM module's settings → a work item type's review steps (Islestone modules
 * A13d4 and A13e; Islestone's `WorkItemTypeReviewStepsSettings.tsx`, same licensor, its
 * ADR 0009 and owner decisions 149, 158 and 159): the type's default review
 * steps, copied onto every new item of the type as its first round, planned
 * and never sent, with the members and the workspace's recipient lists each
 * names; and "Review must finish before Done". A change applies to
 * items made afterwards, never to existing ones. The item's assignee is left
 * out of the copy.
 *
 * Every write is offered only with `manageWorkConfig`, the predicate the
 * usecase asserts (asked on the server); refusals are shown as the server
 * words them. Removing a step goes through the undo toast
 * (`use-type-review-steps.ts`).
 */
import { Plus } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import { EntityListPage } from '@/components/layout/EntityListPage';
import type { PageHeaderBack } from '@/components/layout/PageHeader';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { Switch } from '@/components/ui/switch';
import { createColumns } from '@/components/ui/table';
import { useRemovalWaits } from '@/lib/hooks/pending-removals';
import type { TypeReviewStepData } from '@/lib/pm/work-items/types';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';

import type { ReviewStepDraft } from '../work-items/data/use-review';
import { memberLabel, useAwayWords, useMembers } from '../work-items/data/use-work-config';
import { type PmSettingsAffordances, SETTINGS_PATHS, useWorkItemTypes } from './settings-data';
import { defaultDraftOf, useTypeReviewSteps, useTypeReviewStepWrites } from './use-type-review-steps';

/** The step editor is the work item's (A13d3); it loads when a step is opened. */
const StepEditorDialog = dynamic(() => import('../work-items/detail/ReviewStepEditor').then((m) => m.StepEditorDialog), { ssr: false });

type Editing = { mode: 'add' } | { mode: 'edit'; step: TypeReviewStepData } | null;

export function WorkItemTypeReviewStepsSettings({ typeId, affordances, back }: { typeId: string; affordances: PmSettingsAffordances; back?: PageHeaderBack }) {
    const t = useTranslations('modules.pm.settings');
    const tSteps = useTranslations('modules.pm.settings.typeReviewSteps');
    const tMode = useTranslations('modules.pm.workItems.review.mode');
    const toast = useToast();
    const { data: types } = useWorkItemTypes();
    const { data, error, isLoading } = useTypeReviewSteps(typeId);
    const writes = useTypeReviewStepWrites(typeId);
    // Every write here sends the whole set. One that is sent while a removal can still be taken back leaves its Undo
    // nothing to bring back, and is undone itself when the removal is sent. All open again when the toast goes.
    const removalWaits = useRemovalWaits(useTenantApiUrl()(SETTINGS_PATHS.typeReviewSteps(typeId)));
    const { byId } = useMembers();
    const words = useAwayWords();
    const [editing, setEditing] = useState<Editing>(null);
    const canManage = affordances.manageWorkConfig;
    const typeName = types?.find((ty) => ty.id === typeId)?.name ?? '';
    const required = data?.reviewRequiredForDone ?? false;
    const steps = useMemo(() => data?.steps ?? [], [data]);
    const notFound = !!error && (error as { status?: number }).status === 404;

    const columns = useMemo(() => {
        const move = async (index: number, by: -1 | 1) => {
            const drafts = steps.map(defaultDraftOf);
            const [moved] = drafts.splice(index, 1);
            drafts.splice(index + by, 0, moved!);
            const failure = await writes.save(required, drafts);
            if (failure) toast.error(failure);
        };
        return createColumns<TypeReviewStepData>([
            { id: 'position', header: tSteps('col.position'), cell: ({ row }) => row.original.position },
            { id: 'name', header: tSteps('col.name'), cell: ({ row }) => <span className="text-content-emphasis">{row.original.name}</span> },
            { id: 'mode', header: tSteps('col.mode'), cell: ({ row }) => tMode(row.original.mode) },
            { id: 'days', header: tSteps('col.days'), cell: ({ row }) => row.original.dueInWorkingDays },
            {
                id: 'reviewers',
                header: tSteps('col.reviewers'),
                cell: ({ row }) => {
                    const names = [
                        ...row.original.memberIds.map((id) => words(memberLabel(byId.get(id)) ?? tSteps('formerMember'), byId.get(id)?.away)),
                        ...row.original.lists.map((l) => tSteps(l.archived ? 'archivedList' : 'list', { name: l.name })),
                    ];
                    return names.length > 0 ? names.join(', ') : <span className="text-content-warning">{tSteps('nobody')}</span>;
                },
            },
            ...(canManage
                ? [
                      {
                          id: 'actions',
                          header: t('common.actions'),
                          cell: ({ row }: { row: { original: TypeReviewStepData; index: number } }) => {
                              const s = row.original;
                              const index = steps.findIndex((x) => x.id === s.id);
                              return (
                                  <div className="flex flex-wrap gap-tight">
                                      <Button variant="ghost" size="sm" text={tSteps('edit')} aria-label={tSteps('editNamed', { name: s.name })} disabled={removalWaits} onClick={() => setEditing({ mode: 'edit', step: s })} />
                                      {index > 0 && (
                                          <Button variant="ghost" size="sm" text={tSteps('moveUp')} aria-label={tSteps('moveUpNamed', { name: s.name })} disabled={removalWaits} onClick={() => void move(index, -1)} />
                                      )}
                                      {index < steps.length - 1 && (
                                          <Button variant="ghost" size="sm" text={tSteps('moveDown')} aria-label={tSteps('moveDownNamed', { name: s.name })} disabled={removalWaits} onClick={() => void move(index, 1)} />
                                      )}
                                      <Button
                                          variant="ghost"
                                          size="sm"
                                          text={tSteps('remove')}
                                          aria-label={tSteps('removeNamed', { name: s.name })}
                                          disabled={removalWaits}
                                          onClick={() => data && writes.removeStep(data, s)}
                                      />
                                  </div>
                              );
                          },
                      },
                  ]
                : []),
        ]);
    }, [t, tSteps, tMode, canManage, steps, data, writes, required, toast, byId, words, removalWaits]);

    const saveStep = async (draft: ReviewStepDraft) => {
        const drafts = steps.map(defaultDraftOf);
        if (editing?.mode === 'edit') {
            const i = steps.findIndex((s) => s.id === editing.step.id);
            drafts[i] = draft;
        } else drafts.push(draft);
        return writes.save(required, drafts);
    };

    const toggleRequired = async (value: boolean) => {
        const failure = await writes.save(value, steps.map(defaultDraftOf));
        if (failure) toast.error(failure);
        else toast.success(value ? tSteps('requiredOn') : tSteps('requiredOff'));
    };

    return (
        <EntityListPage<TypeReviewStepData>
            header={{
                title: tSteps('title', { type: typeName }),
                description: tSteps('description'),
                back,
                // Only once the steps are read: a save replaces the whole set.
                actions:
                    canManage && data && steps.length < REVIEW_LIMITS.maxSteps ? (
                        <Button id="pm-new-type-review-step-btn" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={tSteps('add')} disabled={removalWaits} onClick={() => setEditing({ mode: 'add' })} />
                    ) : undefined,
            }}
            banner={
                <div className="space-y-tight">
                    <div className="flex flex-wrap items-center gap-tight">
                        <Switch
                            id="pm-type-review-required"
                            checked={required}
                            disabled={!canManage || !data || removalWaits}
                            onCheckedChange={(v) => void toggleRequired(v)}
                            aria-label={tSteps('requiredFor', { type: typeName })}
                        />
                        <label htmlFor="pm-type-review-required" className="text-sm text-content-default">
                            {tSteps('required')}
                        </label>
                    </div>
                    <p className="text-sm text-content-muted">{tSteps('requiredHint')}</p>
                    {required && data && steps.length === 0 && (
                        <p role="note" className="text-sm text-content-warning">
                            {tSteps('requiredWithoutSteps')}
                        </p>
                    )}
                </div>
            }
            table={{
                data: steps,
                columns,
                loading: isLoading,
                error: error && !notFound ? t('common.loadFailed') : undefined,
                getRowId: (r) => r.id,
                selectionEnabled: false,
                emptyState: notFound ? t('typeFields.notFound') : tSteps('empty'),
                resourceName: (plural: boolean) => (plural ? tSteps('resourcePlural') : tSteps('resource')),
                'data-testid': 'pm-settings-type-review-steps-table',
            }}
        >
            {editing && (
                <StepEditorDialog projectId={null} namedLists={editing.mode === 'edit' ? editing.step.lists : []} initial={editing.mode === 'edit' ? defaultDraftOf(editing.step) : null} onClose={() => setEditing(null)} onSave={saveStep} />
            )}
        </EntityListPage>
    );
}
