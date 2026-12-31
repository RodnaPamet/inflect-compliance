'use client';

/**
 * "Create work items" from a canvas's shapes (Islestone module A30a; in
 * Islestone's `CanvasItems.tsx`, sub-phase 4.2c, same licensor; its owner
 * decision 393): the project, the type and the state, the fields the type
 * requires (`useFieldSet`, the server's own rules) and one title a shape, sent
 * as one create that makes every item or none. A refusal is shown here with
 * the titles kept.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { useProjectLabel } from '@/components/pm/projects/access/PrivateMark';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { useProjectCustomFields } from '@/components/pm/work-items/data/use-custom-fields';
import { useFieldSet, useRefusalText } from '@/components/pm/work-items/data/use-field-sets';
import { useWorkConfig } from '@/components/pm/work-items/data/use-work-config';
import { CustomFieldInput } from '@/components/pm/work-items/fields/CustomFieldInput';
import { EstimateInput } from '@/components/pm/work-items/fields/EstimateInput';
import {
    AssigneePicker,
    CyclePicker,
    GoalPicker,
    LabelsPicker,
    MilestonePicker,
    PriorityPicker,
    StatePicker,
    TypePicker,
    WaitingOnPicker,
} from '@/components/pm/work-items/pickers';
import { Combobox } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { CANVAS_LIMITS } from '@/lib/pm/canvas/schema';
import { CANVAS_CREATE_ITEMS_MAX, CANVAS_ITEM_TITLE_MAX, type CanvasCreatedItem, type CanvasItemRow } from '@/lib/pm/canvas/work-items';
import type { CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';
import { estimateColumnOf } from '@/lib/pm/work-items/estimate';
import { fieldSetGaps, requirementOf, type FieldKey } from '@/lib/pm/work-items/field-sets';
import type { WorkItemPriority } from '@/lib/pm/work-items/types';

import { useCanvasItems } from './use-canvas-items';

interface SharedFields {
    projectId: string;
    typeId: string;
    stateId: string;
    priority: WorkItemPriority;
    assigneeId: string | null;
    waitingOnUserId: string | null;
    labelIds: string[];
    startDate: string | null;
    dueDate: string | null;
    cycleId: string | null;
    milestoneId: string | null;
    goalId: string | null;
    estimate: number | null;
    customFields: Record<string, CustomFieldValueData>;
}

/** What belongs to a project or its team: another project starts these again. */
const OF_THE_PROJECT = { labelIds: [], cycleId: null, milestoneId: null, estimate: null, customFields: {} } satisfies Partial<SharedFields>;

const isEmptyValue = (value: CustomFieldValueData | null) => value === null || value === false || value === '' || (Array.isArray(value) && value.length === 0);

export function CreateWorkItemsDialog({
    pageId,
    projectId,
    shapes,
    description,
    room,
    onCreated,
    onClose,
}: {
    pageId: string;
    /** A project canvas's project (it may be changed); `null` on a workspace canvas. */
    projectId: string | null;
    /** One row an item: a shape, or a line of an electrical design's bill of materials (A34f). */
    shapes: readonly CanvasItemRow[];
    /** What becomes of each row, where it is not a shape's own story. */
    description?: string;
    /** How many more work item shapes the canvas takes. */
    room: number;
    onCreated: (items: CanvasCreatedItem[]) => void;
    onClose: () => void;
}) {
    const t = useTranslations('modules.pm');
    const config = useWorkConfig();
    const { createFromShapes } = useCanvasItems(pageId);
    const refusalText = useRefusalText();
    const liveProjects = useMemo(() => config.projects.filter((p) => !p.archived), [config]);
    const defaultState = (project: string) => {
        const states = config.statesOfTeam(config.projectById.get(project)?.teamId ?? '');
        return (states.find((s) => s.isDefault) ?? states[0])?.id ?? '';
    };
    const [form, setForm] = useState<SharedFields>(() => {
        const project = liveProjects.find((p) => p.id === projectId)?.id ?? liveProjects[0]?.id ?? '';
        return {
            projectId: project,
            typeId: config.types[0]?.id ?? '',
            stateId: defaultState(project),
            priority: 'NONE',
            assigneeId: null,
            waitingOnUserId: null,
            startDate: null,
            dueDate: null,
            goalId: null,
            ...OF_THE_PROJECT,
        };
    });
    const [titles, setTitles] = useState<string[]>(() => shapes.map((s) => s.title));
    const set = <K extends keyof SharedFields>(key: K, value: SharedFields[K]) => setForm((f) => ({ ...f, [key]: value }));

    const teamId = config.projectById.get(form.projectId)?.teamId ?? '';
    const category = config.stateById.get(form.stateId)?.category;
    // Nothing is required of an item made closed, and a closed one waits on nobody.
    const closed = category === 'DONE' || category === 'CANCELLED';
    const projectFields = useProjectCustomFields(form.projectId || undefined);
    const liveFields = useMemo(() => projectFields.filter((f) => !f.archived && f.projectId === form.projectId), [projectFields, form.projectId]);
    const fieldSet = useFieldSet(form.typeId || undefined, form.projectId || undefined, liveFields.map((f) => f.id));
    const required = (key: FieldKey) => !closed && requirementOf(fieldSet, key) === 'REQUIRED';
    const estimateUnit = config.estimateUnitOfProject(form.projectId) ?? null;
    const requiredFields = liveFields.filter((f) => required(`cf:${f.id}`));

    const blocker =
        shapes.length > CANVAS_CREATE_ITEMS_MAX
            ? t('pages.canvas.items.tooMany', { max: CANVAS_CREATE_ITEMS_MAX, count: shapes.length })
            : room <= 0
              ? t('pages.canvas.items.full', { limit: CANVAS_LIMITS.workItemShapes })
              : shapes.length > room
                ? t('pages.canvas.items.room', { limit: CANVAS_LIMITS.workItemShapes, room })
                : liveProjects.length === 0
                  ? t('workItems.new.noProjects')
                  : required('description')
                    ? t('pages.canvas.items.descriptionRequired')
                    : null;

    const submit = async (): Promise<string | null> => {
        const cleaned = titles.map((title) => title.replace(/\s+/g, ' ').trim());
        if (cleaned.some((title) => title.length === 0)) return t('pages.canvas.items.titleRequired');
        const customFields = Object.fromEntries(Object.entries(form.customFields).filter(([id]) => requiredFields.some((f) => f.id === id)));
        // Only a field the type requires was offered: a value given for another type's field is not sent.
        const values = {
            assigneeId: required('assignee') ? form.assigneeId : null,
            waitingOnUserId: required('waitingOn') ? form.waitingOnUserId : null,
            priority: required('priority') ? form.priority : ('NONE' as const),
            labelIds: required('labels') ? form.labelIds : [],
            startDate: required('startDate') ? form.startDate : null,
            dueDate: required('dueDate') ? form.dueDate : null,
            cycleId: required('cycle') ? form.cycleId : null,
            milestoneId: required('milestone') ? form.milestoneId : null,
            goalId: required('goal') ? form.goalId : null,
        };
        const estimate = required('estimate') ? form.estimate : null;
        if (!closed) {
            const gaps = fieldSetGaps(fieldSet, { ...values, description: null, estimate, customFields });
            if (gaps.length > 0) {
                const name = (k: FieldKey) => (k.startsWith('cf:') ? (liveFields.find((f) => f.id === k.slice(3))?.name ?? k) : t(`workItems.fieldSet.field.${k as Exclude<FieldKey, `cf:${string}`>}`));
                return t('workItems.fieldSet.missingBeforeCreate', { fields: gaps.map(name).join(', ') });
            }
        }
        const given = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && v !== 'NONE' && !(Array.isArray(v) && v.length === 0)));
        try {
            onCreated(
                await createFromShapes({
                    projectId: form.projectId,
                    typeId: form.typeId,
                    ...(form.stateId ? { stateId: form.stateId } : {}),
                    ...given,
                    ...(estimate !== null && estimateUnit ? { [estimateColumnOf(estimateUnit)]: estimate } : {}),
                    ...(Object.keys(customFields).length > 0 ? { customFields } : {}),
                    items: shapes.map((s, i) => ({ ...s, title: cleaned[i] })),
                }),
            );
            return null;
        } catch (err) {
            return refusalText(err, t('pages.canvas.items.createFailed'));
        }
    };

    const labelOf = useProjectLabel();
    const projectOptions = liveProjects.map((p) => ({ value: p.id, label: labelOf(p) }));
    return (
        <SettingsFormModal
            open
            onOpenChange={(open) => !open && onClose()}
            title={t('pages.canvas.items.createTitle')}
            description={description ?? t('pages.canvas.items.createDescription')}
            submitLabel={t('pages.canvas.items.submit', { count: shapes.length })}
            submitDisabled={blocker !== null || !form.typeId}
            onSubmit={submit}
        >
            {blocker && <InlineNotice variant="warning">{blocker}</InlineNotice>}
            <FormField label={t('workItems.fields.project')}>
                <Combobox
                    id="pm-canvas-create-project"
                    selected={projectOptions.find((o) => o.value === form.projectId) ?? null}
                    setSelected={(o) => o && setForm((f) => ({ ...f, ...OF_THE_PROJECT, projectId: o.value, stateId: defaultState(o.value) }))}
                    options={projectOptions}
                    caret
                />
            </FormField>
            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                <FormField label={t('workItems.fields.type')}>
                    <TypePicker id="pm-canvas-create-type" value={form.typeId} onChange={(v) => set('typeId', v)} />
                </FormField>
                <FormField label={t('workItems.fields.state')}>
                    <StatePicker id="pm-canvas-create-state" teamId={teamId} value={form.stateId} onChange={(v) => set('stateId', v)} />
                </FormField>
                {required('priority') && (
                    <FormField label={t('workItems.fields.priority')} required>
                        <PriorityPicker id="pm-canvas-create-priority" value={form.priority} onChange={(v) => set('priority', v)} />
                    </FormField>
                )}
                {required('assignee') && (
                    <FormField label={t('workItems.fields.assignee')} required>
                        <AssigneePicker id="pm-canvas-create-assignee" projectId={form.projectId} value={form.assigneeId} onChange={(v) => set('assigneeId', v)} />
                    </FormField>
                )}
                {required('waitingOn') && (
                    <FormField label={t('workItems.fields.waitingOn')} required>
                        <WaitingOnPicker id="pm-canvas-create-waiting-on" projectId={form.projectId} value={form.waitingOnUserId} onChange={(v) => set('waitingOnUserId', v)} />
                    </FormField>
                )}
                {required('labels') && (
                    <FormField label={t('workItems.fields.labels')} required>
                        <LabelsPicker id="pm-canvas-create-labels" teamId={teamId} value={form.labelIds} onChange={(v) => set('labelIds', v)} />
                    </FormField>
                )}
                {required('startDate') && (
                    <FormField label={t('workItems.fields.startDate')} required>
                        <DatePicker id="pm-canvas-create-start" value={parseYMD(form.startDate)} onChange={(d) => set('startDate', toYMD(d))} clearable />
                    </FormField>
                )}
                {required('dueDate') && (
                    <FormField label={t('workItems.fields.dueDate')} required>
                        <DatePicker id="pm-canvas-create-due" value={parseYMD(form.dueDate)} onChange={(d) => set('dueDate', toYMD(d))} clearable />
                    </FormField>
                )}
                {required('cycle') && (
                    <FormField label={t('workItems.fields.cycle')} required>
                        <CyclePicker id="pm-canvas-create-cycle" teamId={teamId} value={form.cycleId} onChange={(v) => set('cycleId', v)} />
                    </FormField>
                )}
                {required('milestone') && (
                    <FormField label={t('workItems.fields.milestone')} required>
                        <MilestonePicker id="pm-canvas-create-milestone" projectId={form.projectId} value={form.milestoneId} onChange={(v) => set('milestoneId', v)} />
                    </FormField>
                )}
                {required('goal') && (
                    <FormField label={t('workItems.fields.goal')} required>
                        <GoalPicker id="pm-canvas-create-goal" value={form.goalId} onChange={(v) => set('goalId', v)} />
                    </FormField>
                )}
                {estimateUnit && required('estimate') && (
                    <FormField label={t('workItems.fields.estimate')} required>
                        <EstimateInput id="pm-canvas-create-estimate" unit={estimateUnit} value={form.estimate} live onChange={(v) => set('estimate', v)} />
                    </FormField>
                )}
                {requiredFields.map((field) => (
                    <FormField key={field.id} label={field.name} required>
                        <CustomFieldInput
                            id={`pm-canvas-create-cf-${field.id}`}
                            field={field}
                            value={form.customFields[field.id]}
                            onChange={(value) => {
                                const { [field.id]: _old, ...rest } = form.customFields;
                                set('customFields', isEmptyValue(value) ? rest : { ...rest, [field.id]: value! });
                            }}
                        />
                    </FormField>
                ))}
            </div>
            <div role="group" aria-labelledby="pm-canvas-create-titles" className="space-y-tight">
                <p id="pm-canvas-create-titles" className="text-sm font-medium text-content-emphasis">
                    {t('pages.canvas.items.titles')}
                </p>
                {titles.map((title, i) => (
                    <Input
                        key={i}
                        aria-label={t('pages.canvas.items.rowTitle', { number: i + 1 })}
                        value={title}
                        maxLength={CANVAS_ITEM_TITLE_MAX}
                        onChange={(e) => setTitles((prev) => prev.map((old, j) => (j === i ? e.target.value : old)))}
                    />
                ))}
            </div>
        </SettingsFormModal>
    );
}
