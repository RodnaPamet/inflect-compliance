'use client';

/**
 * A failed check's work item (Islestone module A33c; Islestone's
 * `FailureItemDialog.tsx`, its owner decision 469, same licensor): open one in the
 * record's project, with the fields the type's field set requires, or link an open one
 * of that project. The result and the item are one request, so neither is saved without
 * the other. The type is the check's when it names one, else the person's choice.
 * Whether opening an item is offered is the read's `viewer.openWorkItem`.
 */
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useProjectCustomFields } from '@/components/pm/work-items/data/use-custom-fields';
import { useFieldSet } from '@/components/pm/work-items/data/use-field-sets';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { EstimateInput } from '@/components/pm/work-items/fields/EstimateInput';
import { AssigneePicker, GoalPicker, MilestonePicker, PriorityPicker, TypePicker, WaitingOnPicker } from '@/components/pm/work-items/pickers';
import { WorkItemPicker } from '@/components/pm/work-items/WorkItemPicker';
import type { ChecklistRecordCheckData } from '@/lib/pm/checklists/record-types';
import { estimateColumnOf } from '@/lib/pm/work-items/estimate';
import { requirementOf, type FieldKey } from '@/lib/pm/work-items/field-sets';
import type { WorkItemPriority } from '@/lib/pm/work-items/types';

import type { ResultBody } from '../data/use-checklist-record';

export interface FailureItemDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId: string;
    check: ChecklistRecordCheckData;
    /** The remark as the card holds it, sent with the result. */
    remark: string | null;
    /** `viewer.openWorkItem`: whether a new item may be opened; linking an open one is always offered. */
    mayOpen: boolean;
    /** Send the result with its item; answers the refusal's sentence, or `null` once saved. */
    onSubmit: (body: ResultBody) => Promise<string | null>;
}

export function FailureItemDialog({ open, onOpenChange, projectId, check, remark, mayOpen, onSubmit }: FailureItemDialogProps) {
    const t = useTranslations('modules.pm.checklists.record.failureItem');
    const config = useWorkConfig();
    const [mode, setMode] = useState<'create' | 'link'>(mayOpen ? 'create' : 'link');
    const [existing, setExisting] = useState<{ id: string; label: string } | null>(null);
    const [typeId, setTypeId] = useState(check.workItemTypeId ?? config.types[0]?.id ?? '');
    const [title, setTitle] = useState(() => t('defaultTitle', { check: check.title }));
    const [description, setDescription] = useState(remark ?? '');
    const [priority, setPriority] = useState<WorkItemPriority>('NONE');
    const [assigneeId, setAssigneeId] = useState<string | null>(null);
    const [waitingOnUserId, setWaitingOnUserId] = useState<string | null>(null);
    const [dueDate, setDueDate] = useState<string | null>(null);
    const [startDate, setStartDate] = useState<string | null>(null);
    const [milestoneId, setMilestoneId] = useState<string | null>(null);
    const [goalId, setGoalId] = useState<string | null>(null);
    const [estimate, setEstimate] = useState<number | null>(null);
    const estimateUnit = config.estimateUnitOfProject(projectId) ?? null;
    const projectFields = useProjectCustomFields(projectId);
    const fieldSet = useFieldSet(typeId || undefined, projectId, projectFields.filter((f) => !f.archived).map((f) => f.id));
    const offered = (key: FieldKey) => requirementOf(fieldSet, key) !== 'HIDDEN';
    const isRequired = (key: FieldKey) => requirementOf(fieldSet, key) === 'REQUIRED';

    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={t('title')}
            description={t('description', { check: check.title })}
            submitLabel={mode === 'create' ? t('submitCreate') : t('submitLink')}
            submitDisabled={mode === 'create' ? !typeId || title.trim() === '' : !existing}
            onSubmit={() =>
                onSubmit({
                    value: 'FAILED',
                    remark,
                    workItem:
                        mode === 'link'
                            ? { existingId: existing!.id }
                            : {
                                  create: {
                                      typeId,
                                      title: title.trim(),
                                      ...(description.trim() && offered('description') ? { description: description.trim() } : {}),
                                      ...(offered('priority') ? { priority } : {}),
                                      ...(assigneeId && offered('assignee') ? { assigneeId } : {}),
                                      ...(waitingOnUserId && isRequired('waitingOn') ? { waitingOnUserId } : {}),
                                      ...(dueDate && offered('dueDate') ? { dueDate } : {}),
                                      ...(startDate && isRequired('startDate') ? { startDate } : {}),
                                      ...(milestoneId && isRequired('milestone') ? { milestoneId } : {}),
                                      ...(goalId && isRequired('goal') ? { goalId } : {}),
                                      ...(estimate !== null && estimateUnit && isRequired('estimate') ? { [estimateColumnOf(estimateUnit)]: estimate } : {}),
                                  },
                              },
                })
            }
        >
            {mayOpen && (
                <ToggleGroup
                    ariaLabel={t('modeLabel')}
                    options={[
                        { value: 'create', label: t('modeCreate'), id: 'failure-item-create' },
                        { value: 'link', label: t('modeLink'), id: 'failure-item-link' },
                    ]}
                    selected={mode}
                    selectAction={(v) => setMode(v as 'create' | 'link')}
                    optionClassName="min-h-11"
                />
            )}
            {mode === 'link' ? (
                <FormField label={t('existing')} description={t('existingHint')} required>
                    <WorkItemPicker id="failure-item-existing" projectId={projectId} value={existing} onChange={setExisting} label={t('existing')} />
                </FormField>
            ) : (
                <>
                    <FormField label={t('itemTitle')} required>
                        <Input id="failure-item-title" value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
                    </FormField>
                    <FormField label={t('type')} required>
                        <TypePicker id="failure-item-type" value={typeId} onChange={setTypeId} />
                    </FormField>
                    {offered('description') && (
                        <FormField label={t('itemDescription')} required={isRequired('description')}>
                            <Textarea id="failure-item-description" value={description} onChange={(e) => setDescription(e.target.value)} />
                        </FormField>
                    )}
                    {offered('priority') && (
                        <FormField label={t('priority')} required={isRequired('priority')}>
                            <PriorityPicker id="failure-item-priority" value={priority} onChange={setPriority} />
                        </FormField>
                    )}
                    {offered('assignee') && (
                        <FormField label={t('assignee')} required={isRequired('assignee')}>
                            <AssigneePicker id="failure-item-assignee" projectId={projectId} value={assigneeId} onChange={setAssigneeId} />
                        </FormField>
                    )}
                    {offered('dueDate') && (
                        <FormField label={t('dueDate')} required={isRequired('dueDate')}>
                            <DatePicker id="failure-item-due" value={parseYMD(dueDate)} onChange={(d) => setDueDate(toYMD(d))} clearable />
                        </FormField>
                    )}
                    {isRequired('waitingOn') && (
                        <FormField label={t('waitingOn')} required>
                            <WaitingOnPicker id="failure-item-waiting-on" projectId={projectId} value={waitingOnUserId} onChange={setWaitingOnUserId} />
                        </FormField>
                    )}
                    {isRequired('startDate') && (
                        <FormField label={t('startDate')} required>
                            <DatePicker id="failure-item-start" value={parseYMD(startDate)} onChange={(d) => setStartDate(toYMD(d))} clearable />
                        </FormField>
                    )}
                    {isRequired('milestone') && (
                        <FormField label={t('milestone')} required>
                            <MilestonePicker id="failure-item-milestone" projectId={projectId} value={milestoneId} onChange={setMilestoneId} />
                        </FormField>
                    )}
                    {isRequired('goal') && (
                        <FormField label={t('goal')} required>
                            <GoalPicker id="failure-item-goal" value={goalId} onChange={setGoalId} />
                        </FormField>
                    )}
                    {estimateUnit && isRequired('estimate') && (
                        <FormField label={t('estimate')} required>
                            <EstimateInput id="failure-item-estimate" unit={estimateUnit} value={estimate} live onChange={setEstimate} />
                        </FormField>
                    )}
                </>
            )}
        </SettingsFormModal>
    );
}
