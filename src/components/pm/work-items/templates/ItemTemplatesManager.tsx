'use client';

/**
 * A PM project's item templates, managed (Islestone module A7c3; Islestone's
 * `ItemTemplatesManager.tsx`, same licensor; a field the chosen type hides is
 * not offered, and a value the template holds for one is skipped when it is
 * used, A10b): create one (name, the item's title, description, type,
 * priority, labels, assignee, "due in N days", the estimate in the project's
 * team's unit, A19b, and sub-items), change it, archive or restore it, and
 * delete it through the undo toast. Offered to a viewer who may change the
 * project (`manageItemTemplates`, asked on the server), from the project's
 * page. The description is written in the item-text editor (A12d); a
 * template's description is sent only when the person changed it, so a
 * formatted one is kept. Custom-field values are set through the API.
 *
 * "Add a Question template" (A10c, Islestone's owner decision 116) fills the
 * form for the first type whose field set shows the answer, due in five days;
 * the person reviews it and saves through the ordinary template route.
 */
import { useTranslations } from 'next-intl';
import { useState, type FormEvent } from 'react';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@inflect/ui/components/ui/typography';
import { itemTextHasContent, type ItemTextDocument } from '@/lib/pm/item-text';
import { countedEstimate, estimateColumnOf, type EstimateUnitValue } from '@/lib/pm/work-items/estimate';
import { requirementOf, type FieldKey } from '@/lib/pm/work-items/field-sets';
import { QUESTION_TEMPLATE_DUE_IN_DAYS, typeShowsAnswer } from '@/lib/pm/work-items/question-preset';
import { TEMPLATE_LIMITS } from '@/lib/pm/work-items/templates';
import type { WorkItemPriority, WorkItemTemplateData } from '@/lib/pm/work-items/types';

import { ItemTextBox, ItemTextPrompt } from '../../item-text/ItemTextBox';
import { useFieldSet } from '../data/use-field-sets';
import { useItemTemplateManager } from '../data/use-item-templates';
import { useWorkConfig } from '../data/use-work-config';
import { EstimateInput } from '../fields/EstimateInput';
import { AssigneePicker, LabelsPicker, PriorityPicker, TypePicker } from '../pickers';

interface Draft {
    name: string;
    title: string;
    description: ItemTextDocument | null;
    /** Whether the person changed the description since the form was filled. */
    descriptionChanged: boolean;
    typeId: string;
    priority: WorkItemPriority;
    labelIds: string[];
    assigneeId: string | null;
    dueInDays: string;
    /** The estimate in the project's team's unit (A19b); `null` for none. */
    estimate: number | null;
    subItems: string;
}

function draftOf(t: WorkItemTemplateData | null, defaultTypeId: string, estimateUnit: EstimateUnitValue | null = null): Draft {
    return {
        name: t?.name ?? '',
        title: t?.title ?? '',
        description: t?.description ?? null,
        descriptionChanged: false,
        typeId: t?.typeId ?? defaultTypeId,
        priority: t?.priority ?? 'NONE',
        labelIds: t?.labelIds ?? [],
        assigneeId: t?.assigneeId ?? null,
        dueInDays: t?.dueInDays !== null && t?.dueInDays !== undefined ? String(t.dueInDays) : '',
        estimate: t ? countedEstimate(estimateUnit, t) : null,
        subItems: (t?.subItems ?? []).map((s) => s.title).join('\n'),
    };
}

export function ItemTemplatesManager({
    open,
    onOpenChange,
    projectId,
    teamId,
    projectName,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    projectId: string;
    teamId: string;
    projectName: string;
}) {
    const tManager = useTranslations('modules.pm.workItems.templates');
    const config = useWorkConfig();
    const api = useItemTemplateManager(projectId, open);
    const defaultTypeId = config.types[0]?.id ?? '';
    const [editing, setEditing] = useState<WorkItemTemplateData | null>(null);
    const [draft, setDraft] = useState<Draft>(() => draftOf(null, defaultTypeId));
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setDraft((d) => ({ ...d, [k]: v }));
    // A field the chosen type hides is not offered (A10b).
    const fieldSet = useFieldSet(draft.typeId || undefined, open ? projectId : undefined, []);
    const offered = (key: FieldKey) => requirementOf(fieldSet, key) !== 'HIDDEN';

    // The estimate (A19b), when the project's team estimates.
    const estimateUnit = config.estimateUnitOfTeam(teamId) ?? null;

    // The description's editor (A12d) holds the text it began with, so each form begins its own.
    const [formKey, setFormKey] = useState(0);
    const [writing, setWriting] = useState(false);
    const beginForm = () => {
        setFormKey((k) => k + 1);
        setWriting(false);
    };

    const startEdit = (t: WorkItemTemplateData | null) => {
        beginForm();
        setEditing(t);
        setDraft(draftOf(t, defaultTypeId, estimateUnit));
        setError(null);
    };
    const questionTypeId = config.types.find((type) => typeShowsAnswer(config.fieldSetEntries, type.id))?.id ?? null;
    const startQuestion = (typeId: string) => {
        const name = tManager('questionName');
        beginForm();
        setDraft({ ...draftOf(null, typeId), name, title: name, dueInDays: String(QUESTION_TEMPLATE_DUE_IN_DAYS) });
        setError(null);
    };

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        if (!draft.name.trim() || !draft.title.trim()) {
            setError(tManager('required'));
            return;
        }
        const days = draft.dueInDays.trim();
        if (days && (!/^\d{1,4}$/.test(days) || Number(days) > TEMPLATE_LIMITS.dueInDaysMax)) {
            setError(tManager('dueInDaysInvalid', { max: TEMPLATE_LIMITS.dueInDaysMax }));
            return;
        }
        const body: Record<string, unknown> = {
            name: draft.name.trim(),
            title: draft.title.trim(),
            typeId: draft.typeId || null,
            priority: draft.priority,
            labelIds: draft.labelIds,
            assigneeId: draft.assigneeId,
            dueInDays: days ? Number(days) : null,
            // One estimate per template, in the team's unit; clearing sends null.
            ...(estimateUnit ? { [estimateColumnOf(estimateUnit)]: draft.estimate } : {}),
            subItems: draft.subItems
                .split('\n')
                .map((l) => l.trim())
                .filter(Boolean)
                .map((title) => ({ title })),
        };
        if (!editing || draft.descriptionChanged) body.description = draft.description && itemTextHasContent(draft.description) ? draft.description : null;
        setSaving(true);
        const out = editing ? await api.update(editing.id, body) : await api.create(body);
        setSaving(false);
        if (out instanceof Error) {
            setError(out.reason ?? tManager('failed'));
            return;
        }
        startEdit(null);
    };

    return (
        <Modal
            showModal={open}
            setShowModal={(v) => {
                const next = typeof v === 'function' ? v(open) : v;
                if (!next) onOpenChange(false);
            }}
            title={tManager('title', { project: projectName })}
            onClose={() => onOpenChange(false)}
        >
            <Modal.Header title={tManager('title', { project: projectName })} description={tManager('description')} />
            <Modal.Body>
                <div className="space-y-section">
                    <section aria-labelledby="pm-tpl-list-heading" className="space-y-default">
                        <Heading level={2} id="pm-tpl-list-heading">
                            {tManager('listHeading')}
                        </Heading>
                        {api.isLoading ? (
                            <p className="text-sm text-content-muted">{tManager('loading')}</p>
                        ) : api.templates.length === 0 ? (
                            <p className="text-sm text-content-muted">{tManager('empty')}</p>
                        ) : (
                            <ul className="space-y-tight">
                                {api.templates.map((t) => (
                                    <li key={t.id} className="flex flex-wrap items-center justify-between gap-tight border-t border-border-subtle pt-2 first:border-t-0">
                                        <div className="min-w-0">
                                            <p className="text-sm text-content-emphasis">
                                                {t.name}
                                                {t.archived && <span className="ml-2 text-xs text-content-muted">{tManager('archived')}</span>}
                                            </p>
                                            <p className="text-xs text-content-muted">{tManager('makes', { title: t.title, count: t.subItems.length })}</p>
                                        </div>
                                        <div className="flex flex-wrap gap-tight">
                                            <Button type="button" variant="ghost" size="sm" text={tManager('edit')} aria-label={tManager('editNamed', { name: t.name })} onClick={() => startEdit(t)} />
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                text={t.archived ? tManager('unarchive') : tManager('archive')}
                                                aria-label={t.archived ? tManager('unarchiveNamed', { name: t.name }) : tManager('archiveNamed', { name: t.name })}
                                                onClick={() => void api.update(t.id, { archived: !t.archived })}
                                            />
                                            <Button type="button" variant="ghost" size="sm" text={tManager('delete')} aria-label={tManager('deleteNamed', { name: t.name })} onClick={() => api.remove(t)} />
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </section>
                    <form onSubmit={submit} className="space-y-default" aria-labelledby="pm-tpl-form-heading">
                        <div className="flex flex-wrap items-center justify-between gap-tight">
                            <Heading level={2} id="pm-tpl-form-heading">
                                {editing ? tManager('editHeading', { name: editing.name }) : tManager('createHeading')}
                            </Heading>
                            {!editing && questionTypeId && <Button id="pm-tpl-question-btn" type="button" variant="secondary" size="sm" text={tManager('addQuestion')} onClick={() => startQuestion(questionTypeId)} />}
                        </div>
                        <FormField label={tManager('name')} required>
                            <Input id="pm-tpl-name" value={draft.name} maxLength={TEMPLATE_LIMITS.nameLength} onChange={(e) => set('name', e.target.value)} />
                        </FormField>
                        <FormField label={tManager('itemTitle')} required>
                            <Input id="pm-tpl-title" value={draft.title} maxLength={TEMPLATE_LIMITS.titleLength} onChange={(e) => set('title', e.target.value)} />
                        </FormField>
                        {offered('description') && (
                            <FormField label={tManager('itemDescription')}>
                                {writing || draft.description ? (
                                    <ItemTextBox
                                        key={formKey}
                                        projectId={projectId}
                                        id="pm-tpl-description"
                                        initial={draft.description}
                                        onChange={(description) => setDraft((d) => ({ ...d, description, descriptionChanged: true }))}
                                        label={tManager('itemDescription')}
                                        autoFocus={writing}
                                    />
                                ) : (
                                    <ItemTextPrompt id="pm-tpl-description" label={tManager('itemDescription')} text={tManager('descriptionPrompt')} onOpen={() => setWriting(true)} />
                                )}
                            </FormField>
                        )}
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                            <FormField label={tManager('type')}>
                                <TypePicker id="pm-tpl-type" value={draft.typeId} onChange={(v) => set('typeId', v)} />
                            </FormField>
                            {offered('priority') && (
                                <FormField label={tManager('priority')}>
                                    <PriorityPicker id="pm-tpl-priority" value={draft.priority} onChange={(v) => set('priority', v)} />
                                </FormField>
                            )}
                            {offered('assignee') && (
                                <FormField label={tManager('assignee')}>
                                    <AssigneePicker id="pm-tpl-assignee" projectId={projectId} value={draft.assigneeId} onChange={(v) => set('assigneeId', v)} />
                                </FormField>
                            )}
                            {offered('labels') && (
                                <FormField label={tManager('labels')}>
                                    <LabelsPicker id="pm-tpl-labels" teamId={teamId} value={draft.labelIds} onChange={(v) => set('labelIds', v)} />
                                </FormField>
                            )}
                            {offered('dueDate') && (
                                <FormField label={tManager('dueInDays')} description={tManager('dueInDaysHint')}>
                                    <Input id="pm-tpl-due" inputMode="numeric" value={draft.dueInDays} maxLength={4} onChange={(e) => set('dueInDays', e.target.value)} />
                                </FormField>
                            )}
                            {estimateUnit && offered('estimate') && (
                                <FormField label={tManager('estimate')}>
                                    <EstimateInput id="pm-tpl-estimate" unit={estimateUnit} value={draft.estimate} live onChange={(v) => set('estimate', v)} />
                                </FormField>
                            )}
                        </div>
                        <FormField label={tManager('subItems')} description={tManager('subItemsHint', { max: TEMPLATE_LIMITS.subItems })}>
                            <Textarea id="pm-tpl-subitems" value={draft.subItems} rows={3} onChange={(e) => set('subItems', e.target.value)} />
                        </FormField>
                        {error && (
                            <p role="alert" className="text-sm text-content-error">
                                {error}
                            </p>
                        )}
                        <div className="flex flex-wrap gap-tight">
                            <Button id="pm-tpl-save-btn" type="submit" variant="primary" loading={saving} text={editing ? tManager('save') : tManager('create')} />
                            {editing && <Button type="button" variant="secondary" text={tManager('cancelEdit')} onClick={() => startEdit(null)} />}
                        </div>
                    </form>
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button type="button" variant="secondary" text={tManager('done')} onClick={() => onOpenChange(false)} />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
