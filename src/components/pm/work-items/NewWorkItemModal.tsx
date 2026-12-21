'use client';

/**
 * Create a PM work item: title, description, project (unless the view fixes
 * it), type, state, priority, assignee, labels and due date (Islestone module
 * A3; Islestone's `NewWorkItemModal.tsx`, same licensor; cycles came with
 * A6, milestones with A7, item templates with A7c3; custom fields, field sets
 * and estimates arrive with their areas, and the description's editor with
 * A12). From a template, the form is filled from it and only what the person
 * then changes is sent: the server applies the rest, its sub-items and field
 * values, and skips what no longer fits. The
 * description is plain text the server keeps as an item-text document by its
 * lines. The server's refusal is shown in the dialog with the text kept;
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
import { Textarea } from '@/components/ui/textarea';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { itemTextPlainText } from '@/lib/pm/item-text';
import type { WorkItemDetailData, WorkItemPriority } from '@/lib/pm/work-items/types';

import { useItemTemplates } from './data/use-item-templates';
import { useWorkConfig } from './data/use-work-config';
import { useWorkItemMutations } from './data/use-work-item-mutations';
import { AssigneePicker, CyclePicker, LabelsPicker, MilestonePicker, PriorityPicker, StatePicker, TypePicker, WaitingOnPicker } from './pickers';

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
    description: string;
    projectId: string;
    typeId: string;
    stateId: string;
    priority: WorkItemPriority;
    assigneeId: string | null;
    labelIds: string[];
    dueDate: string | null;
    cycleId: string | null;
    milestoneId: string | null;
    /** Whom the item waits on (A10a), offered while the chosen state is open. */
    waitingOnUserId: string | null;
    /** The item template the form started from (A7c3), or none. */
    templateId: string | null;
}

/** The fields a template fills; once chosen, only what the person then changes is sent (the server applies the rest). */
const TEMPLATE_FIELDS = ['title', 'description', 'typeId', 'priority', 'assigneeId', 'labelIds', 'dueDate', 'milestoneId'] as const;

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
    const liveProjects = useMemo(() => config.projects.filter((p) => !p.archived), [config]);

    const blank = useMemo<FormState>(() => {
        const projectId = initial?.projectId ?? liveProjects[0]?.id ?? '';
        const teamId = config.projectById.get(projectId)?.teamId ?? '';
        const states = config.statesOfTeam(teamId);
        return {
            title: '',
            description: '',
            projectId,
            typeId: config.types[0]?.id ?? '',
            stateId: initial?.stateId ?? (states.find((s) => s.isDefault) ?? states[0])?.id ?? '',
            priority: 'NONE',
            assigneeId: null,
            labelIds: [],
            dueDate: null,
            cycleId: initial?.cycleId && config.cycleById.get(initial.cycleId)?.teamId === teamId ? initial.cycleId : null,
            milestoneId: initial?.milestoneId && config.milestoneById.get(initial.milestoneId)?.projectId === projectId ? initial.milestoneId : null,
            waitingOnUserId: null,
            templateId: null,
        };
    }, [config, initial, liveProjects]);

    const [form, setForm] = useState<FormState>(blank);
    // The fields the person changed since a template filled the form.
    const [touched, setTouched] = useState<ReadonlySet<string>>(new Set());
    const [error, setError] = useState<string | null>(null);
    const [submitting, setSubmitting] = useState(false);
    const [confirmDiscard, setConfirmDiscard] = useState(false);

    // A new opening starts from the view's preset; reset on the closed-to-open
    // transition only, never while the person types.
    const wasOpen = useRef(false);
    useEffect(() => {
        if (open && !wasOpen.current) {
            setForm(blank);
            setTouched(new Set());
            setError(null);
        }
        wasOpen.current = open;
    }, [open, blank]);

    const dirty = form.title.trim() !== '' || form.description.trim() !== '';
    const teamId = config.projectById.get(form.projectId)?.teamId ?? '';
    // A closed item waits on nobody (A10a): into a closed state, none is offered or sent.
    const stateCategory = config.stateById.get(form.stateId)?.category;
    const stateClosed = stateCategory === 'DONE' || stateCategory === 'CANCELLED';

    const requestClose = () => {
        if (dirty && !submitting) setConfirmDiscard(true);
        else onOpenChange(false);
    };
    const set = <K extends keyof FormState>(key: K, value: FormState[K]) => {
        setForm((f) => ({ ...f, [key]: value }));
        setTouched((prev) => (prev.has(key) ? prev : new Set([...prev, key])));
    };
    const { data: templates } = useItemTemplates(open && form.projectId ? form.projectId : null);

    /** Fill the form from a template; the server applies its sub-items and field values. */
    const applyTemplate = (templateId: string | null) => {
        const tpl = templateId ? (templates ?? []).find((x) => x.id === templateId) : undefined;
        setTouched(new Set());
        if (!tpl) {
            setForm((f) => ({ ...f, templateId: null }));
            return;
        }
        const due = tpl.dueInDays !== null ? new Date(Date.now() + tpl.dueInDays * 86_400_000) : null;
        setForm((f) => ({
            ...f,
            templateId: tpl.id,
            title: tpl.title,
            description: tpl.description ? itemTextPlainText(tpl.description) : '',
            typeId: tpl.typeId ?? f.typeId,
            priority: tpl.priority,
            assigneeId: tpl.assigneeId,
            labelIds: tpl.labelIds,
            dueDate: due ? toYMD(due) : null,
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
            // A template belongs to a project.
            templateId: null,
        }));
    };

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!form.title.trim()) {
            setError(t('new.titleRequired'));
            return;
        }
        setSubmitting(true);
        setError(null);
        const full: Record<string, unknown> = {
            projectId: form.projectId,
            typeId: form.typeId,
            title: form.title.trim(),
            ...(form.description.trim() ? { description: form.description } : {}),
            ...(form.stateId ? { stateId: form.stateId } : {}),
            priority: form.priority,
            ...(form.assigneeId ? { assigneeId: form.assigneeId } : {}),
            ...(form.labelIds.length ? { labelIds: form.labelIds } : {}),
            ...(form.dueDate ? { dueDate: form.dueDate } : {}),
            ...(form.cycleId ? { cycleId: form.cycleId } : {}),
            ...(form.milestoneId ? { milestoneId: form.milestoneId } : {}),
            ...(form.waitingOnUserId && !stateClosed ? { waitingOnUserId: form.waitingOnUserId } : {}),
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
            if (touched.has('description') && !form.description.trim()) body.description = null;
            if (touched.has('milestoneId') && !form.milestoneId) body.milestoneId = null;
        }
        const result = await mutations.create(body);
        setSubmitting(false);
        if (result instanceof ApiClientError) {
            setError(result.reason ?? t('toast.failed'));
            return;
        }
        onOpenChange(false);
        onCreated?.(result);
    };

    const projectOptions = liveProjects.map((p) => ({ value: p.id, label: `${p.name} (${p.keyPrefix})` }));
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
                preventDefaultClose={dirty}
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
                                <Input id="pm-work-item-title-input" value={form.title} onChange={(e) => set('title', e.target.value)} autoFocus maxLength={500} />
                            </FormField>
                            <FormField label={t('fields.description')}>
                                <Textarea id="pm-work-item-description-input" value={form.description} onChange={(e) => set('description', e.target.value)} rows={4} maxLength={20_000} />
                            </FormField>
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
                                <FormField label={t('fields.priority')}>
                                    <PriorityPicker id="pm-work-item-priority-input" value={form.priority} onChange={(v) => set('priority', v)} />
                                </FormField>
                                {config.affordances.assign && (
                                    <FormField label={t('fields.assignee')}>
                                        <AssigneePicker id="pm-work-item-assignee-input" value={form.assigneeId} onChange={(v) => set('assigneeId', v)} />
                                    </FormField>
                                )}
                                {!stateClosed && (
                                    <FormField label={t('fields.waitingOn')}>
                                        <WaitingOnPicker id="pm-work-item-waiting-on-input" value={form.waitingOnUserId} onChange={(v) => set('waitingOnUserId', v)} />
                                    </FormField>
                                )}
                                <FormField label={t('fields.labels')}>
                                    <LabelsPicker id="pm-work-item-labels-input" teamId={teamId} value={form.labelIds} onChange={(v) => set('labelIds', v)} />
                                </FormField>
                                {config.openCyclesOfTeam(teamId).length > 0 && (
                                    <FormField label={t('fields.cycle')}>
                                        <CyclePicker id="pm-work-item-cycle-input" teamId={teamId} value={form.cycleId} onChange={(v) => set('cycleId', v)} />
                                    </FormField>
                                )}
                                {config.milestonesOfProject(form.projectId).length > 0 && (
                                    <FormField label={t('fields.milestone')}>
                                        <MilestonePicker id="pm-work-item-milestone-input" projectId={form.projectId} value={form.milestoneId} onChange={(v) => set('milestoneId', v)} />
                                    </FormField>
                                )}
                                <FormField label={t('fields.dueDate')}>
                                    <DatePicker id="pm-work-item-due-input" value={parseYMD(form.dueDate)} onChange={(d) => set('dueDate', toYMD(d))} clearable />
                                </FormField>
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
