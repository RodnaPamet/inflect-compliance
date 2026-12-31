'use client';

/**
 * Create a PM work item: title, description, project (unless the view fixes
 * it), type, state, priority, assignee, labels and due date (Islestone module
 * A3; Islestone's `NewWorkItemModal.tsx`, same licensor; cycles came with
 * A6, milestones with A7, item templates with A7c3, the type's field set with
 * A10b, the estimate in the project's team's unit with A19b, the description's
 * editor and its mentions with A12d). A field the type hides is not offered or sent; one it requires is
 * marked, its custom fields and its start date offered too, and a create that
 * leaves one empty is stopped here with the check the server makes. From a
 * template, the form is filled from it and only what the person
 * then changes is sent: the server applies the rest, its sub-items and field
 * values, and skips what no longer fits. The server's refusal is shown in the dialog with the text kept;
 * closing a dirty form asks first. The created row reaches every list through
 * the shared cache.
 */
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Combobox } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { useMediaQuery } from '@inflect/ui/components/ui/hooks/use-media-query';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { firmOfKey } from '@/lib/pm/firms/firm';
import { itemTextHasContent, itemTextPlainText, type ItemTextDocument } from '@/lib/pm/item-text';
import type { CustomFieldValueData } from '@/lib/pm/work-items/custom-fields';
import { countedEstimate, estimateColumnOf } from '@/lib/pm/work-items/estimate';
import { fieldOfMember, fieldSetGaps, requirementOf, type FieldKey } from '@/lib/pm/work-items/field-sets';
import type { WorkItemDetailData, WorkItemPriority } from '@/lib/pm/work-items/types';

import { ItemTextBox, ItemTextPrompt } from '../item-text/ItemTextBox';
import { useProjectLabel } from '../projects/access/PrivateMark';
import { useProjectCustomFields } from './data/use-custom-fields';
import { useFieldSet, useRefusalText } from './data/use-field-sets';
import { useItemTemplates } from './data/use-item-templates';
import { useWorkConfig } from './data/use-work-config';
import { useWorkItemMutations } from './data/use-work-item-mutations';
import { CustomFieldInput } from './fields/CustomFieldInput';
import { EstimateInput } from './fields/EstimateInput';
import { AssigneePicker, CyclePicker, GoalPicker, LabelsPicker, MilestonePicker, PriorityPicker, StatePicker, TypePicker, WaitingOnPicker } from './pickers';

export interface NewWorkItemInitial {
    projectId?: string;
    stateId?: string;
    parentId?: string;
    /** Shown above the form when a parent is preset. */
    parentKey?: string;
    /** The cycle a new item joins (a cycle's page, A6c), when it is the project's team's. */
    cycleId?: string;
    /** The milestone a new item counts towards (a milestone's page, A7b), when it is the project's. */
    milestoneId?: string;
}

interface FormState {
    title: string;
    description: ItemTextDocument | null;
    projectId: string;
    typeId: string;
    stateId: string;
    priority: WorkItemPriority;
    assigneeId: string | null;
    labelIds: string[];
    dueDate: string | null;
    /** Offered only when the type requires it (A10b). */
    startDate: string | null;
    /** The type's required custom fields (A10b): field id → value, `null` for one the person cleared. */
    customFields: Record<string, CustomFieldValueData | null>;
    cycleId: string | null;
    milestoneId: string | null;
    /** The item's own goal (A16c). */
    goalId: string | null;
    /** Whom the item waits on (A10a), a person's id or a firm's key (8.4h), offered while the chosen state is open. */
    waitingOn: string | null;
    /** The estimate in the project's team's unit (A19b): points, or minutes for hours. */
    estimate: number | null;
    /** The item template the form started from (A7c3), or none. */
    templateId: string | null;
}

/** The fields a template fills; once chosen, only what the person then changes is sent (the server applies the rest). */
const TEMPLATE_FIELDS = ['title', 'description', 'typeId', 'priority', 'assigneeId', 'labelIds', 'dueDate', 'milestoneId'] as const;

/** A field input's answer as the form keeps it: `null` for an empty one. */
function filledOrNull(value: CustomFieldValueData | null): CustomFieldValueData | null {
    return value === false || value === '' || (Array.isArray(value) && value.length === 0) ? null : value;
}

export function NewWorkItemModal({
    open,
    onOpenChange,
    initial,
    onCreated,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initial?: NewWorkItemInitial;
    onCreated?: (item: WorkItemDetailData) => void;
}) {
    const t = useTranslations('modules.pm.workItems');
    // The discard dialog's words through the module catalogue's root, as the
    // destructive-vocabulary guard reads a `ConfirmDialog`'s label.
    const tm = useTranslations('modules');
    const config = useWorkConfig();
    const mutations = useWorkItemMutations();
    const refusalText = useRefusalText();
    // A guest's projects may be of several levels: only those where they may create (8.4g).
    const liveProjects = useMemo(() => config.projects.filter((p) => !p.archived && p.offers?.create !== false), [config]);

    const blank = useMemo<FormState>(() => {
        // The first open project, a real one before the sample (8.2).
        const projectId = initial?.projectId ?? (liveProjects.find((p) => !p.sample) ?? liveProjects[0])?.id ?? '';
        const teamId = config.projectById.get(projectId)?.teamId ?? '';
        const states = config.statesOfTeam(teamId);
        return {
            title: '',
            description: null,
            projectId,
            typeId: config.types[0]?.id ?? '',
            stateId: initial?.stateId ?? (states.find((s) => s.isDefault) ?? states[0])?.id ?? '',
            priority: 'NONE',
            assigneeId: null,
            labelIds: [],
            dueDate: null,
            startDate: null,
            customFields: {},
            cycleId: initial?.cycleId && config.cycleById.get(initial.cycleId)?.teamId === teamId ? initial.cycleId : null,
            milestoneId: initial?.milestoneId && config.milestoneById.get(initial.milestoneId)?.projectId === projectId ? initial.milestoneId : null,
            goalId: null,
            waitingOn: null,
            estimate: null,
            templateId: null,
        };
    }, [config, initial, liveProjects]);

    const [form, setForm] = useState<FormState>(blank);
    // The fields the person changed since a template filled the form.
    const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);
    // The description's editor (A12d): shown once asked for or filled, and begun again on a template's text.
    const [writing, setWriting] = useState(false);
    const [editorKey, setEditorKey] = useState(0);

    // A new opening starts from the view's preset; reset on the closed-to-open
    // transition only, never while the person types.
    const wasOpen = useRef(false);
    useEffect(() => {
        if (open && !wasOpen.current) {
            setForm(blank);
            setTouched(new Set());
            setError(null);
            setWriting(false);
        }
        wasOpen.current = open;
    }, [open, blank]);

    // Typing starts in the title. Not `autoFocus`: that takes the focus before
    // the dialog has noted its opener, and closing then leaves the focus on no
    // control at all. On a phone the sheet itself keeps it (no keyboard rises).
    const { isMobile } = useMediaQuery();
    const titleRef = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!open || isMobile) return;
        const frame = requestAnimationFrame(() => titleRef.current?.focus());
        return () => cancelAnimationFrame(frame);
    }, [open, isMobile]);

    const described = form.description !== null && itemTextHasContent(form.description);
    const dirty = form.title.trim() !== '' || described;
    const teamId = config.projectById.get(form.projectId)?.teamId ?? '';
    // A closed item waits on nobody (A10a): into a closed state, none is offered or sent.
    const stateCategory = config.stateById.get(form.stateId)?.category;
    const stateClosed = stateCategory === 'DONE' || stateCategory === 'CANCELLED';
    // The type's field set (A10b), from the server's rules.
    const projectFields = useProjectCustomFields(open && form.projectId ? form.projectId : undefined);
    const liveFields = useMemo(() => projectFields.filter((f) => !f.archived && f.projectId === form.projectId), [projectFields, form.projectId]);
    const fieldSet = useFieldSet(form.typeId || undefined, open && form.projectId ? form.projectId : undefined, liveFields.map((f) => f.id));
    const offered = (key: FieldKey) => requirementOf(fieldSet, key) !== 'HIDDEN';
    const isRequired = (key: FieldKey) => requirementOf(fieldSet, key) === 'REQUIRED';
    // The estimate (A19b): offered in the project's team's unit, when it estimates.
    const estimateUnit = config.estimateUnitOfProject(form.projectId) ?? null;
    const requiredFields = liveFields.filter((f) => isRequired(`cf:${f.id}`));

    const requestClose = () => {
        if (submitting) return;
        if (dirty) setConfirmDiscard(true);
        else onOpenChange(false);
    };
    const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
        setForm((f) => ({ ...f, [key]: value }));
        setTouched((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
    };
    const { data: templates } = useItemTemplates(open && form.projectId ? form.projectId : null);
    const template = form.templateId ? (templates ?? []).find((x) => x.id === form.templateId) : undefined;

    /** Fill the form from a template; the server applies its sub-items and field values. */
    const applyTemplate = (templateId: string | null) => {
        const tpl = templateId ? (templates ?? []).find((x) => x.id === templateId) : undefined;
        setTouched(new Set());
        if (!tpl) {
            setForm((f) => ({ ...f, templateId: null }));
            return;
        }
        setEditorKey((k) => k + 1);
        const due = tpl.dueInDays !== null ? new Date(Date.now() + tpl.dueInDays * 86_400_000) : null;
        setForm((f) => ({
            ...f,
            templateId: tpl.id,
            title: tpl.title,
            description: tpl.description,
            typeId: tpl.typeId ?? f.typeId,
            priority: tpl.priority,
            assigneeId: tpl.assigneeId,
            labelIds: tpl.labelIds,
            dueDate: due ? toYMD(due) : null,
            estimate: countedEstimate(config.estimateUnitOfProject(f.projectId), tpl),
        }));
    };

    const changeProject = (projectId: string) => {
        const team = config.projectById.get(projectId)?.teamId ?? '';
        const states = config.statesOfTeam(team);
        setForm((f) => ({
            ...f,
            projectId,
            stateId: (states.find((s) => s.isDefault) ?? states[0])?.id ?? '',
            labelIds: f.labelIds.filter((id) => {
                const label = config.labelById.get(id);
                return !!label && (label.teamId === null || label.teamId === team);
            }),
            // A cycle belongs to a team: another team's project clears it.
            cycleId: f.cycleId && config.cycleById.get(f.cycleId)?.teamId === team ? f.cycleId : null,
            // A milestone belongs to a project: another project clears it.
            milestoneId: f.milestoneId && config.milestoneById.get(f.milestoneId)?.projectId === projectId ? f.milestoneId : null,
            // An estimate is in the team's unit: a team with another unit clears it.
            estimate: config.estimateUnitOfTeam(team) === config.estimateUnitOfProject(f.projectId) ? f.estimate : null,
            // A template and custom fields belong to a project.
            templateId: null,
            customFields: {},
        }));
    };

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!form.title.trim()) {
            setError(t('new.titleRequired'));
            return;
        }
        if (!stateClosed) {
            const gaps = fieldSetGaps(fieldSet, {
                description: form.description && itemTextPlainText(form.description),
                assigneeId: form.assigneeId,
                waitingOnUserId: form.waitingOn,
                priority: form.priority,
                labelIds: form.labelIds,
                startDate: form.startDate,
                dueDate: form.dueDate,
                cycleId: form.cycleId,
                milestoneId: form.milestoneId,
                goalId: form.goalId,
                estimate: form.estimate,
                // The server adds the template's own field values.
                customFields: { ...template?.customFields, ...form.customFields },
            });
            if (gaps.length > 0) {
                const name = (k: FieldKey) => (k.startsWith('cf:') ? (liveFields.find((f) => f.id === k.slice(3))?.name ?? k) : t(`fieldSet.field.${k as Exclude<FieldKey, `cf:${string}`>}`));
                setError(t('fieldSet.missingBeforeCreate', { fields: gaps.map(name).join(', ') }));
                return;
            }
        }
        // Only the fields the chosen type requires were offered: a value given
        // for another type's field is not sent.
        const customFields = Object.fromEntries(Object.entries(form.customFields).filter(([id]) => isRequired(`cf:${id}`)));
        setSubmitting(true);
        setError(null);
        const full: Record<string, unknown> = {
            projectId: form.projectId,
            typeId: form.typeId,
            title: form.title.trim(),
            ...(described ? { description: form.description } : {}),
            ...(form.stateId ? { stateId: form.stateId } : {}),
            priority: form.priority,
            ...(form.assigneeId ? { assigneeId: form.assigneeId } : {}),
            ...(form.labelIds.length ? { labelIds: form.labelIds } : {}),
            ...(form.dueDate ? { dueDate: form.dueDate } : {}),
            ...(form.startDate && isRequired('startDate') ? { startDate: form.startDate } : {}),
            ...(Object.keys(customFields).length ? { customFields } : {}),
            ...(form.cycleId ? { cycleId: form.cycleId } : {}),
            ...(form.milestoneId ? { milestoneId: form.milestoneId } : {}),
            ...(form.goalId ? { goalId: form.goalId } : {}),
            ...(form.waitingOn && !stateClosed ? (firmOfKey(form.waitingOn) ? { waitingOnFirmId: firmOfKey(form.waitingOn) } : { waitingOnUserId: form.waitingOn }) : {}),
            ...(form.estimate !== null && estimateUnit && offered('estimate') ? { [estimateColumnOf(estimateUnit)]: form.estimate } : {}),
            ...(initial?.parentId ? { parentId: initial.parentId } : {}),
        };
        // From a template, send it and only what the person changed: the
        // server fills the rest (and skips what no longer fits, naming it).
        const body: Record<string, unknown> = form.templateId
            ? Object.fromEntries(Object.entries(full).filter(([k]) => !(TEMPLATE_FIELDS as readonly string[]).includes(k) || touched.has(k)))
            : full;
        if (form.templateId) {
            body.templateId = form.templateId;
            if (touched.has('dueDate') && !form.dueDate) body.dueDate = null;
            if (touched.has('assigneeId') && !form.assigneeId) body.assigneeId = null;
            if (touched.has('labelIds') && form.labelIds.length === 0) body.labelIds = [];
            if (touched.has('description') && !described) body.description = null;
            if (touched.has('milestoneId') && !form.milestoneId) body.milestoneId = null;
            // The template's estimate stands unless the person changed it (A19b).
            if (!touched.has('estimate')) {
                delete body.estimatePoints;
                delete body.estimateMinutes;
            } else if (form.estimate === null && estimateUnit && offered('estimate')) body[estimateColumnOf(estimateUnit)] = null;
        }
        // A value held for a field this type hides (chosen for another type) is not sent.
        for (const member of Object.keys(body)) {
            const key = fieldOfMember(member);
            if (key && !offered(key)) delete body[member];
        }
        const result = await mutations.create(body);
        setSubmitting(false);
        if (result instanceof ApiClientError) {
            setError(refusalText(result, t('toast.failed')));
            return;
        }
        onOpenChange(false);
        onCreated?.(result);
    };

    const labelOf = useProjectLabel();
    const projectOptions = liveProjects.map((p) => ({ value: p.id, label: labelOf(p) }));
    const templateOptions = [{ value: '', label: t('new.noTemplate') }, ...(templates ?? []).map((x) => ({ value: x.id, label: x.name }))];

    return (
        <>
            <Modal
                showModal={open}
                setShowModal={(v) => {
                    const next = typeof v === 'function' ? v(open) : v;
                    if (!next) requestClose();
                }}
                title={t('new.title')}
                preventDefaultClose={submitting}
                onClose={requestClose}
            >
                <Modal.Header title={t('new.title')} description={initial?.parentKey ? t('new.subItemOf', { key: initial.parentKey }) : undefined} />
                <Modal.Form onSubmit={submit}>
                    <Modal.Body>
                        <div className="space-y-default">
                            {liveProjects.length === 0 && <p role="alert">{t('new.noProjects')}</p>}
                            {(templates ?? []).length > 0 && (
                                <FormField label={t('fields.template')} description={form.templateId ? t('new.templateHint') : undefined}>
                                    <Combobox
                                        id="pm-work-item-template-input"
                                        selected={templateOptions.find((o) => o.value === (form.templateId ?? '')) ?? null}
                                        setSelected={(o) => o && applyTemplate(o.value || null)}
                                        options={templateOptions}
                                        caret
                                    />
                                </FormField>
                            )}
                            <FormField label={t('fields.title')} required>
                                <Input id="pm-work-item-title-input" value={form.title} onChange={(e) => set('title', e.target.value)} ref={titleRef} maxLength={500} />
                            </FormField>
                            {offered('description') && (
                                <FormField label={t('fields.description')} required={isRequired('description')}>
                                    {writing || described ? (
                                        <ItemTextBox
                                            key={editorKey}
                                            projectId={form.projectId}
                                            id="pm-work-item-description-input"
                                            initial={form.description}
                                            onChange={(doc) => {
                                                setWriting(true);
                                                set('description', doc);
                                            }}
                                            label={t('fields.description')}
                                            autoFocus={writing}
                                        />
                                    ) : (
                                        <ItemTextPrompt id="pm-work-item-description-input" label={t('fields.description')} text={t('new.descriptionPrompt')} onOpen={() => setWriting(true)} />
                                    )}
                                </FormField>
                            )}
                            {!initial?.projectId && (
                                <FormField label={t('fields.project')}>
                                    <Combobox
                                        id="pm-work-item-project-input"
                                        selected={projectOptions.find((o) => o.value === form.projectId) ?? null}
                                        setSelected={(o) => o && changeProject(o.value)}
                                        options={projectOptions}
                                        caret
                                    />
                                </FormField>
                            )}
                            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                                <FormField label={t('fields.type')}>
                                    <TypePicker id="pm-work-item-type-input" value={form.typeId} onChange={(v) => set('typeId', v)} />
                                </FormField>
                                <FormField label={t('fields.state')}>
                                    <StatePicker id="pm-work-item-state-input" teamId={teamId} value={form.stateId} onChange={(v) => set('stateId', v)} />
                                </FormField>
                                {offered('priority') && (
                                    <FormField label={t('fields.priority')} required={isRequired('priority')}>
                                        <PriorityPicker id="pm-work-item-priority-input" value={form.priority} onChange={(v) => set('priority', v)} />
                                    </FormField>
                                )}
                                {config.affordances.assign && offered('assignee') && (
                                    <FormField label={t('fields.assignee')} required={isRequired('assignee')}>
                                        <AssigneePicker id="pm-work-item-assignee-input" projectId={form.projectId} value={form.assigneeId} onChange={(v) => set('assigneeId', v)} />
                                    </FormField>
                                )}
                                {!stateClosed && offered('waitingOn') && (
                                    <FormField label={t('fields.waitingOn')} required={isRequired('waitingOn')}>
                                        <WaitingOnPicker firms id="pm-work-item-waiting-on-input" projectId={form.projectId} value={form.waitingOn} onChange={(v) => set('waitingOn', v)} />
                                    </FormField>
                                )}
                                {offered('labels') && (
                                    <FormField label={t('fields.labels')} required={isRequired('labels')}>
                                        <LabelsPicker id="pm-work-item-labels-input" teamId={teamId} value={form.labelIds} onChange={(v) => set('labelIds', v)} />
                                    </FormField>
                                )}
                                {(config.openCyclesOfTeam(teamId).length > 0 || isRequired('cycle')) && offered('cycle') && (
                                    <FormField label={t('fields.cycle')} required={isRequired('cycle')}>
                                        <CyclePicker id="pm-work-item-cycle-input" teamId={teamId} value={form.cycleId} onChange={(v) => set('cycleId', v)} />
                                    </FormField>
                                )}
                                {(config.milestonesOfProject(form.projectId).length > 0 || isRequired('milestone')) && offered('milestone') && (
                                    <FormField label={t('fields.milestone')} required={isRequired('milestone')}>
                                        <MilestonePicker id="pm-work-item-milestone-input" projectId={form.projectId} value={form.milestoneId} onChange={(v) => set('milestoneId', v)} />
                                    </FormField>
                                )}
                                {((config.goals?.length ?? 0) > 0 || isRequired('goal')) && offered('goal') && (
                                    <FormField label={t('fields.goal')} required={isRequired('goal')}>
                                        <GoalPicker id="pm-work-item-goal-input" value={form.goalId} onChange={(v) => set('goalId', v)} />
                                    </FormField>
                                )}
                                {estimateUnit && offered('estimate') && (
                                    <FormField label={t('fields.estimate')} required={isRequired('estimate')}>
                                        <EstimateInput id="pm-work-item-estimate-input" unit={estimateUnit} value={form.estimate} live onChange={(v) => set('estimate', v)} />
                                    </FormField>
                                )}
                                {offered('dueDate') && (
                                    <FormField label={t('fields.dueDate')} required={isRequired('dueDate')}>
                                        <DatePicker id="pm-work-item-due-input" value={parseYMD(form.dueDate)} onChange={(d) => set('dueDate', toYMD(d))} clearable />
                                    </FormField>
                                )}
                                {isRequired('startDate') && (
                                    <FormField label={t('fields.startDate')} required>
                                        <DatePicker id="pm-work-item-start-input" value={parseYMD(form.startDate)} onChange={(d) => set('startDate', toYMD(d))} clearable />
                                    </FormField>
                                )}
                                {requiredFields.map((field) => (
                                    <FormField key={field.id} label={field.name} required>
                                        <CustomFieldInput
                                            id={`pm-work-item-cf-${field.id}-input`}
                                            field={field}
                                            value={(field.id in form.customFields ? form.customFields[field.id] : (template?.customFields[field.id] as CustomFieldValueData | undefined)) ?? undefined}
                                            onChange={(value) => set('customFields', { ...form.customFields, [field.id]: filledOrNull(value) })}
                                        />
                                    </FormField>
                                ))}
                            </div>
                            {error && (
                                <p role="alert" className="text-sm text-content-error" id="pm-work-item-create-error">
                                    {error}
                                </p>
                            )}
                        </div>
                    </Modal.Body>
                    <Modal.Footer>
                        <Modal.Actions>
                            <Button type="button" variant="secondary" onClick={requestClose} text={t('new.cancel')} />
                            <Button id="pm-work-item-create-submit" type="submit" variant="primary" loading={submitting} disabled={liveProjects.length === 0} text={t('new.submit')} />
                        </Modal.Actions>
                    </Modal.Footer>
                </Modal.Form>
            </Modal>
            <ConfirmDialog
                showModal={confirmDiscard}
                setShowModal={setConfirmDiscard}
                tone="danger"
                title={tm('pm.workItems.new.discardTitle')}
                description={tm('pm.workItems.new.discardBody')}
                confirmLabel={tm('pm.workItems.new.discardConfirm')}
                cancelLabel={tm('pm.workItems.new.keepEditing')}
                onConfirm={() => {
                    setConfirmDiscard(false);
                    onOpenChange(false);
                }}
            />
        </>
    );
}
