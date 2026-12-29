'use client';

/**
 * The checklist editor (Islestone module A33c; Islestone's `ChecklistEditor.tsx`, same
 * licensor; its owner decisions 467, 468 and 527). Sections and checks in order, each
 * check's title, guidance and rules, a section's sign-off and, on a project's
 * checklist, its suggested signer. "Save" writes the next version and says so; a
 * version never changes, so the versions list is read-only. "Move up" and "Move down"
 * on each section and check are announced in a live region; beside them each is dragged
 * by its handle.
 *
 * The editor keeps each section's and check's key from the version it was opened on and
 * sends it back; a new one is sent without a key and the server mints it. Whether the
 * viewer may change the checklist is the server's answer (`canManage`).
 *
 * "Evidence needed" is offered where the deployment attaches files (`files`); without
 * them such a check cannot pass, so it is shown only where one already asks for it, to
 * turn it off.
 *
 * The recipient list (A33e) is who is sent a completed record: the workspace's lists,
 * and on a project's checklist that project's too. It is the checklist's, not a
 * version's, so changing it alone saves no version.
 */
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { GripVertical, Plus } from 'lucide-react';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Input } from '@/components/ui/input';
import { shadedRowVariants } from '@/components/ui/shaded-row';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Heading } from '@inflect/ui/components/ui/typography';
import { useUsableRecipientLists, useWorkspaceRecipientLists } from '@/components/pm/recipient-lists/use-recipient-lists';
import { usePersonOptions } from '@/components/pm/work-items/data/use-work-config';
import { ApiClientError } from '@/lib/pm/data/api-client';
import {
    CHECKLIST_CHECKS_MAX,
    CHECKLIST_CHECK_TITLE_MAX,
    CHECKLIST_DESCRIPTION_MAX,
    CHECKLIST_GUIDANCE_MAX,
    CHECKLIST_NAME_MAX,
    CHECKLIST_SECTIONS_MAX,
    CHECKLIST_SECTION_TITLE_MAX,
    type ChecklistContentInput,
    type ChecklistData,
} from '@/lib/pm/checklists/types';
import { useTenantHref } from '@/lib/tenant-context-provider';

import { ChecklistVersionsList } from './ChecklistVersionsList';
import { useChecklist, useChecklistWrites } from './data/use-checklists';
import {
    addCheck,
    addSection,
    draftOf,
    draftToInput,
    emptyDraft,
    moveCheck,
    moveSection,
    placeCheck,
    placeSection,
    positionOf,
    removeCheck,
    removeSection,
    type CheckDraft,
    type ChecklistDraft,
    type SectionDraft,
} from './checklist-draft';
import { useChecklistDropMonitor, useChecklistRow, type ChecklistDrop, type ChecklistRowKind } from './use-checklist-dnd';

export interface ChecklistEditorProps {
    /** The checklist as the server read it; `null` for a new one. */
    initial: ChecklistData | null;
    /** The project a project checklist belongs to; `null` for the workspace's. */
    project: { id: string; name: string; keyPrefix: string; archived: boolean } | null;
    canManage: boolean;
    /** Whether this deployment attaches files (`PM_FILES`): a check may ask for evidence. */
    files?: boolean;
    types: ReadonlyArray<{ id: string; name: string }>;
    /** The page's back affordance. */
    back?: { smart: true };
}

/**
 * A section's or a check's row: dragged by its handle (pointer only; "Move up"
 * and "Move down" are the keyboard's), and a drop target for the rows that may
 * land on it.
 */
function DragRow({
    kind,
    localId,
    enabled,
    handleLabel,
    className,
    testId,
    children,
}: {
    kind: ChecklistRowKind;
    localId: string;
    enabled: boolean;
    handleLabel: string;
    className: string;
    testId: string;
    children: ReactNode;
}) {
    const ref = useRef<HTMLLIElement | null>(null);
    const handleRef = useRef<HTMLSpanElement | null>(null);
    useChecklistRow(ref, handleRef, kind, localId, enabled);
    return (
        <li ref={ref} className={shadedRowVariants({ className })} data-testid={testId}>
            {enabled && (
                <span ref={handleRef} title={handleLabel} className="float-right ml-2 inline-flex size-8 cursor-grab items-center justify-center rounded text-content-muted hover:bg-bg-muted" data-testid={`${testId}-handle`}>
                    <GripVertical aria-hidden className="size-4" />
                </span>
            )}
            {children}
        </li>
    );
}

/** The refusal a person reads: the server's sentence, or `fallback`. */
function refusalOf(err: unknown, fallback: string): string {
    return err instanceof ApiClientError && err.reason ? err.reason : fallback;
}

export function ChecklistEditor({ initial, project, canManage, files = false, types, back }: ChecklistEditorProps) {
    const t = useTranslations('modules.pm.checklists.editor');
    const tList = useTranslations('modules.pm.checklists');
    const toast = useToast();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const writes = useChecklistWrites();
    const { data: live } = useChecklist(initial?.id ?? null, initial ?? undefined);
    const checklist = live ?? initial;
    const [draft, setDraft] = useState<ChecklistDraft>(() => (initial ? draftOf(initial) : emptyDraft()));
    const [announcement, setAnnouncement] = useState('');
    const [saving, setSaving] = useState(false);
    const [confirmArchive, setConfirmArchive] = useState(false);
    const editable = canManage && !(checklist?.archived ?? false);
    const projectId = project?.id ?? checklist?.projectId ?? null;
    // Whoever signs a section today is named also when they may not be chosen any more (8.1d).
    const { options: memberOptions, isLoading: membersLoading } = usePersonOptions(projectId, [...(checklist?.current.sections ?? []), ...draft.sections].map((s) => s.defaultSignerUserId), projectId !== null);
    const projectLists = useUsableRecipientLists(projectId);
    const workspaceLists = useWorkspaceRecipientLists(projectId === null);
    const lists = projectId === null ? workspaceLists.data : projectLists.data;
    const checkCount = draft.sections.reduce((n, s) => n + s.checks.length, 0);
    const listId = useId();

    const listOptions = useMemo<ComboboxOption[]>(() => (lists ?? []).map((l) => ({ value: l.id, label: l.name })), [lists]);
    // A list archived since is still the checklist's: said, so that it can be cleared or replaced.
    const chosenList = listOptions.find((o) => o.value === draft.recipientListId) ?? (draft.recipientListId && lists ? { value: draft.recipientListId, label: t('formerRecipientList') } : null);
    const typeOptions = useMemo<ComboboxOption[]>(() => types.map((ty) => ({ value: ty.id, label: ty.name })), [types]);

    const patchSection = (localId: string, patch: Partial<SectionDraft>) =>
        setDraft((d) => ({ ...d, sections: d.sections.map((s) => (s.localId === localId ? { ...s, ...patch } : s)) }));
    const patchCheck = (sectionId: string, checkId: string, patch: Partial<CheckDraft>) =>
        setDraft((d) => ({
            ...d,
            sections: d.sections.map((s) => (s.localId === sectionId ? { ...s, checks: s.checks.map((c) => (c.localId === checkId ? { ...c, ...patch } : c)) } : s)),
        }));

    const onMoveSection = (index: number, by: -1 | 1) => {
        const section = draft.sections[index];
        if (!section) return;
        setDraft((d) => moveSection(d, index, by));
        setAnnouncement(t('movedSection', { title: section.title || t('untitled'), position: index + by + 1, count: draft.sections.length }));
    };
    const onMoveCheck = (sectionIndex: number, index: number, by: -1 | 1) => {
        const section = draft.sections[sectionIndex];
        const check = section?.checks[index];
        if (!section || !check) return;
        setDraft((d) => moveCheck(d, sectionIndex, index, by));
        setAnnouncement(t('movedCheck', { title: check.title || t('untitled'), position: index + by + 1, count: section.checks.length }));
    };

    // A drop (pointer): the same pure moves, announced as the buttons' are.
    const draftRef = useRef(draft);
    useEffect(() => {
        draftRef.current = draft;
    }, [draft]);
    const onDrop = useCallback(
        (drop: ChecklistDrop) => {
            const before = draftRef.current;
            const after = drop.kind === 'section' ? placeSection(before, drop.fromId, drop.toId, drop.edge) : placeCheck(before, drop.checkId, drop.target);
            if (after === before) return;
            setDraft(after);
            const id = drop.kind === 'section' ? drop.fromId : drop.checkId;
            const place = positionOf(after, drop.kind, id);
            const rowTitle = drop.kind === 'section' ? after.sections.find((sec) => sec.localId === id)?.title : after.sections.flatMap((sec) => sec.checks).find((c) => c.localId === id)?.title;
            if (place) setAnnouncement(t(drop.kind === 'section' ? 'movedSection' : 'movedCheck', { title: rowTitle || t('untitled'), position: place.position, count: place.count }));
        },
        [t],
    );
    const sectionsRef = useRef<HTMLOListElement | null>(null);
    useChecklistDropMonitor(onDrop, sectionsRef, editable);

    async function save() {
        const input: ChecklistContentInput = draftToInput(draft, projectId !== null);
        setSaving(true);
        try {
            if (!checklist) {
                const created = await writes.create(projectId, input);
                toast.success(t('created'));
                router.replace(tenantHref(`/pm/checklists/${encodeURIComponent(created.checklist.id)}`));
                return;
            }
            const result = await writes.save(checklist, input);
            setDraft(draftOf(result.checklist));
            if (!result.versionSaved && result.checklist.recipientListId !== checklist.recipientListId) toast.success(t('savedRecipientList', { number: result.checklist.currentVersionNumber }));
            else if (!result.versionSaved) toast.success(t('savedNoVersion', { number: result.checklist.currentVersionNumber }));
            else toast.success(t('savedAsVersion', { number: result.checklist.currentVersionNumber, previous: result.checklist.currentVersionNumber - 1 }));
        } catch (err) {
            toast.error(refusalOf(err, t('saveFailed')));
        } finally {
            setSaving(false);
        }
    }

    async function setArchived(archived: boolean) {
        if (!checklist) return;
        try {
            await writes.setArchived(checklist, archived);
            toast.success(archived ? t('archivedDone') : t('restoredDone'));
            router.refresh();
        } catch (err) {
            toast.error(refusalOf(err, t('archiveFailed')));
        }
    }

    const title = checklist ? checklist.name : t('newTitle');
    const scopeLine = project ? t('scopeProject', { project: project.name }) : t('scopeWorkspace');
    const actions = (
        <div className="flex flex-wrap items-center gap-tight">
            {checklist && canManage && !(project?.archived ?? false) && (
                <Button
                    variant="secondary"
                    text={checklist.archived ? t('restore') : t('archive')}
                    onClick={() => (checklist.archived ? void setArchived(false) : setConfirmArchive(true))}
                />
            )}
            {editable && <Button variant="primary" text={checklist ? t('save') : t('create')} loading={saving} onClick={() => void save()} />}
        </div>
    );

    return (
        <DashboardLayout
            header={{
                title,
                description: checklist ? `${scopeLine} · ${tList('versionNumber', { number: checklist.currentVersionNumber })}` : scopeLine,
                ...(back ? { back } : {}),
                actions,
            }}
            data-testid="pm-checklist-editor"
        >
            <p className="sr-only" aria-live="polite" role="status">
                {announcement}
            </p>
            {checklist?.archived && <p className="text-sm text-content-muted">{t('archivedNote')}</p>}
            {!canManage && <p className="text-sm text-content-muted">{t('readOnly')}</p>}
            <section aria-labelledby={`${listId}-details`} className="space-y-default">
                <Heading level={2} id={`${listId}-details`}>
                    {t('details')}
                </Heading>
                <FormField label={t('name')} required>
                    <Input id="checklist-name" value={draft.name} maxLength={CHECKLIST_NAME_MAX} disabled={!editable} onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))} />
                </FormField>
                <FormField label={t('description')}>
                    <Textarea
                        id="checklist-description"
                        value={draft.description}
                        maxLength={CHECKLIST_DESCRIPTION_MAX}
                        disabled={!editable}
                        onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                    />
                </FormField>
                <FormField label={t('recipientList')} hint={t('recipientListHint')}>
                    <Combobox
                        id="checklist-recipient-list"
                        disabled={!editable}
                        selected={chosenList}
                        setSelected={(o) => setDraft((d) => ({ ...d, recipientListId: o?.value ?? null }))}
                        options={listOptions}
                        placeholder={t('noRecipientList')}
                    />
                </FormField>
                {draft.recipientListId && editable && (
                    <Button variant="secondary" text={t('clearRecipientList')} onClick={() => setDraft((d) => ({ ...d, recipientListId: null }))} />
                )}
            </section>

            <section aria-labelledby={`${listId}-sections`} className="space-y-default">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={2} id={`${listId}-sections`}>
                        {t('sections')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('counts', { sections: draft.sections.length, checks: checkCount })}</p>
                </div>
                {draft.sections.length === 0 && <p className="text-sm text-content-muted">{t('addASection')}</p>}
                <ol className="space-y-default" ref={sectionsRef}>
                    {draft.sections.map((section, si) => (
                        <DragRow
                            key={section.localId}
                            kind="section"
                            localId={section.localId}
                            enabled={editable}
                            handleLabel={t('dragSection', { position: si + 1 })}
                            className="space-y-tight"
                            testId="checklist-section"
                        >
                            <div className="flex flex-wrap items-end gap-tight">
                                <FormField label={t('sectionTitle', { position: si + 1 })} className="min-w-0 flex-1">
                                    <Input
                                        id={`section-title-${section.localId}`}
                                        value={section.title}
                                        maxLength={CHECKLIST_SECTION_TITLE_MAX}
                                        disabled={!editable}
                                        onChange={(e) => patchSection(section.localId, { title: e.target.value })}
                                    />
                                </FormField>
                                {editable && (
                                    <div className="flex flex-wrap gap-tight">
                                        <Button variant="secondary" text={t('moveUp')} aria-label={t('moveSectionUp', { position: si + 1 })} disabled={si === 0} onClick={() => onMoveSection(si, -1)} />
                                        <Button
                                            variant="secondary"
                                            text={t('moveDown')}
                                            aria-label={t('moveSectionDown', { position: si + 1 })}
                                            disabled={si === draft.sections.length - 1}
                                            onClick={() => onMoveSection(si, 1)}
                                        />
                                        <Button variant="secondary" text={t('removeSection')} aria-label={t('removeSectionNamed', { position: si + 1 })} onClick={() => setDraft((d) => removeSection(d, si))} />
                                    </div>
                                )}
                            </div>
                            <div className="flex flex-wrap items-center gap-tight">
                                <Switch
                                    id={`section-signoff-${section.localId}`}
                                    checked={section.signOffRequired}
                                    disabled={!editable}
                                    onCheckedChange={(v) => patchSection(section.localId, { signOffRequired: v, defaultSignerUserId: v ? section.defaultSignerUserId : null })}
                                />
                                <label htmlFor={`section-signoff-${section.localId}`} className="text-sm text-content-default">
                                    {t('signOffRequired')}
                                </label>
                            </div>
                            {section.signOffRequired && projectId !== null && (
                                <FormField label={t('defaultSigner')} hint={t('defaultSignerHint')}>
                                    <Combobox
                                        id={`section-signer-${section.localId}`}
                                        disabled={!editable}
                                        selected={memberOptions.find((o) => o.value === section.defaultSignerUserId) ?? (section.defaultSignerUserId && membersLoading ? { value: section.defaultSignerUserId, label: '…' } : null)}
                                        setSelected={(o) => patchSection(section.localId, { defaultSignerUserId: o?.value ?? null })}
                                        options={memberOptions}
                                        placeholder={t('noSigner')}
                                    />
                                </FormField>
                            )}
                            <ol className="space-y-tight">
                                {section.checks.map((check, ci) => (
                                    <DragRow
                                        key={check.localId}
                                        kind="check"
                                        localId={check.localId}
                                        enabled={editable}
                                        handleLabel={t('dragCheck', { position: ci + 1 })}
                                        className="space-y-tight"
                                        testId="checklist-check"
                                    >
                                        <div className="flex flex-wrap items-end gap-tight">
                                            <FormField label={t('checkTitle', { position: ci + 1 })} className="min-w-0 flex-1">
                                                <Input
                                                    id={`check-title-${check.localId}`}
                                                    value={check.title}
                                                    maxLength={CHECKLIST_CHECK_TITLE_MAX}
                                                    disabled={!editable}
                                                    onChange={(e) => patchCheck(section.localId, check.localId, { title: e.target.value })}
                                                />
                                            </FormField>
                                            {editable && (
                                                <div className="flex flex-wrap gap-tight">
                                                    <Button variant="secondary" text={t('moveUp')} aria-label={t('moveCheckUp', { position: ci + 1 })} disabled={ci === 0} onClick={() => onMoveCheck(si, ci, -1)} />
                                                    <Button
                                                        variant="secondary"
                                                        text={t('moveDown')}
                                                        aria-label={t('moveCheckDown', { position: ci + 1 })}
                                                        disabled={ci === section.checks.length - 1}
                                                        onClick={() => onMoveCheck(si, ci, 1)}
                                                    />
                                                    <Button variant="secondary" text={t('removeCheck')} aria-label={t('removeCheckNamed', { position: ci + 1 })} onClick={() => setDraft((d) => removeCheck(d, si, ci))} />
                                                </div>
                                            )}
                                        </div>
                                        <FormField label={t('guidance')}>
                                            <Textarea
                                                id={`check-guidance-${check.localId}`}
                                                value={check.guidance}
                                                maxLength={CHECKLIST_GUIDANCE_MAX}
                                                disabled={!editable}
                                                onChange={(e) => patchCheck(section.localId, check.localId, { guidance: e.target.value })}
                                            />
                                        </FormField>
                                        <div className="flex flex-wrap gap-default">
                                            {([...(files || check.evidenceRequired ? (['evidenceRequired'] as const) : []), 'failNeedsWorkItem', 'notApplicableAllowed'] as const).map((rule) => (
                                                <div key={rule} className="flex items-center gap-tight">
                                                    <Switch
                                                        id={`check-${rule}-${check.localId}`}
                                                        checked={check[rule]}
                                                        disabled={!editable}
                                                        onCheckedChange={(v) => patchCheck(section.localId, check.localId, { [rule]: v })}
                                                    />
                                                    <label htmlFor={`check-${rule}-${check.localId}`} className="text-sm text-content-default">
                                                        {t(`rule.${rule}`)}
                                                    </label>
                                                </div>
                                            ))}
                                        </div>
                                        {check.failNeedsWorkItem && (
                                            <FormField label={t('workItemType')} hint={t('workItemTypeHint')}>
                                                <Combobox
                                                    id={`check-type-${check.localId}`}
                                                    disabled={!editable}
                                                    selected={typeOptions.find((o) => o.value === check.workItemTypeId) ?? null}
                                                    setSelected={(o) => patchCheck(section.localId, check.localId, { workItemTypeId: o?.value ?? null })}
                                                    options={typeOptions}
                                                    placeholder={t('projectDefaultType')}
                                                />
                                            </FormField>
                                        )}
                                    </DragRow>
                                ))}
                            </ol>
                            {editable && (
                                <Button
                                    variant="secondary"
                                    icon={<Plus className="size-4" aria-hidden />}
                                    text={t('addCheck')}
                                    disabled={checkCount >= CHECKLIST_CHECKS_MAX}
                                    onClick={() => setDraft((d) => addCheck(d, si))}
                                />
                            )}
                        </DragRow>
                    ))}
                </ol>
                {editable && (
                    <Button variant="secondary" icon={<Plus className="size-4" aria-hidden />} text={t('addSection')} disabled={draft.sections.length >= CHECKLIST_SECTIONS_MAX} onClick={() => setDraft((d) => addSection(d))} />
                )}
            </section>

            {checklist && <ChecklistVersionsList checklistId={checklist.id} />}

            {checklist && (
                <ConfirmDialog
                    showModal={confirmArchive}
                    setShowModal={setConfirmArchive}
                    tone="warning"
                    title={t('archiveTitle')}
                    description={t('archiveBody')}
                    confirmLabel={t('archiveConfirm')}
                    onConfirm={async () => {
                        await setArchived(true);
                    }}
                />
            )}
        </DashboardLayout>
    );
}
