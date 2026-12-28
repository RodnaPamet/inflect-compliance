'use client';

/**
 * One review step, added or edited (Islestone modules A13d3 and A13e;
 * Islestone's `StepEditorDialog` of `ReviewSteps.tsx`, same licensor): its
 * name, whether all of its reviewers or any one of them must sign off, the
 * working days it is due after it opens, and the members and recipient lists
 * it names. A work item's review section and a type's default steps (Settings)
 * both open it: an item (`projectId`) is offered the workspace's lists and its
 * project's, a type (`projectId` null) only the workspace's, since a type
 * spans every project. A list the step already names and can no longer use
 * stays in the picker, so it can be taken out: the server refuses it.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState, type FormEvent } from 'react';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ReviewStepListData, ReviewStepModeValue } from '@/lib/pm/work-items/types';

import { useUsableRecipientLists, useWorkspaceRecipientLists } from '../../recipient-lists/use-recipient-lists';
import type { ReviewStepDraft, ReviewWriteResult } from '../data/use-review';
import { memberChoice, useMembersOf } from '../data/use-work-config';

export function StepEditorDialog({
    projectId,
    namedLists,
    initial,
    onClose,
    onSave,
}: {
    /** The item's project, or null for a type's default step. */
    projectId: string | null;
    /** The lists the step names now, archived ones included. */
    namedLists: readonly ReviewStepListData[];
    initial: ReviewStepDraft | null;
    onClose: () => void;
    onSave: (draft: ReviewStepDraft) => Promise<ReviewWriteResult>;
}) {
    const tEditor = useTranslations('modules.pm.workItems.review');
    const tItem = useTranslations('modules.pm.workItems');
    const { members, isLoading: membersLoading } = useMembersOf(projectId);
    const [name, setName] = useState(initial?.name ?? '');
    const [mode, setMode] = useState<ReviewStepModeValue>(initial?.mode ?? 'ALL');
    const [days, setDays] = useState(String(initial?.dueInWorkingDays ?? 3));
    const [memberIds, setMemberIds] = useState<string[]>(initial?.memberIds ?? []);
    const [listIds, setListIds] = useState<string[]>(initial?.recipientListIds ?? []);
    const projectLists = useUsableRecipientLists(projectId);
    const workspaceLists = useWorkspaceRecipientLists(projectId === null);
    const lists = projectId ? projectLists : workspaceLists;
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const modeOptions: ComboboxOption[] = (['ALL', 'ANY'] as const).map((m) => ({ value: m, label: tEditor(`mode.${m}`) }));
    const memberOptions = useMemo<ComboboxOption[]>(
        () => members.map((m) => ({ value: m.id, label: memberChoice(m) ?? tItem('detail.unknownMember') })),
        [members, tItem],
    );
    const listOptions = useMemo<ComboboxOption[]>(() => {
        const usable = lists.data ?? [];
        const gone = namedLists.filter((l) => !usable.some((u) => u.id === l.id));
        // Whether a live one belongs elsewhere is known once the usable lists are read.
        const goneLabel = (l: ReviewStepListData) => (l.archived ? tEditor('archivedList', { name: l.name }) : lists.data ? tEditor('otherList', { name: l.name }) : l.name);
        return [
            ...usable.map((l) => ({ value: l.id, label: projectId && !l.projectId ? tEditor('workspaceList', { name: l.name }) : l.name })),
            ...gone.map((l) => ({ value: l.id, label: goneLabel(l) })),
        ];
    }, [lists.data, namedLists, projectId, tEditor]);

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        const n = Number(days);
        if (!name.trim()) return setError(tEditor('editor.nameRequired'));
        if (!/^\d{1,2}$/.test(days) || n < REVIEW_LIMITS.minDueInWorkingDays || n > REVIEW_LIMITS.maxDueInWorkingDays) {
            return setError(tEditor('editor.daysInvalid', { max: REVIEW_LIMITS.maxDueInWorkingDays }));
        }
        if (memberIds.length === 0 && listIds.length === 0) return setError(tEditor('editor.nobody'));
        setSaving(true);
        const failure = await onSave({ name: name.trim(), mode, dueInWorkingDays: n, memberIds, recipientListIds: listIds });
        setSaving(false);
        if (failure) setError(failure);
        else onClose();
    };

    const title = initial ? tEditor('editor.editTitle') : tEditor('editor.addTitle');
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={title}
            onClose={onClose}
        >
            <Modal.Header title={title} description={tEditor('editor.description')} />
            <Modal.Form onSubmit={submit}>
                <Modal.Body>
                    <div className="space-y-default">
                        <FormField label={tEditor('editor.name')}>
                            <Input id="pm-review-step-name" maxLength={REVIEW_LIMITS.stepNameMax} value={name} onChange={(e) => setName(e.target.value)} />
                        </FormField>
                        <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                            <FormField label={tEditor('editor.mode')}>
                                <Combobox
                                    id="pm-review-step-mode"
                                    selected={modeOptions.find((o) => o.value === mode) ?? null}
                                    setSelected={(o) => o && setMode(o.value as ReviewStepModeValue)}
                                    options={modeOptions}
                                    caret
                                    hideSearch
                                />
                            </FormField>
                            <FormField label={tEditor('editor.days')} hint={tEditor('editor.daysHint')}>
                                <Input id="pm-review-step-days" inputMode="numeric" maxLength={2} value={days} onChange={(e) => setDays(e.target.value)} />
                            </FormField>
                        </div>
                        <FormField label={tEditor('editor.members')}>
                            <Combobox
                                id="pm-review-step-members"
                                multiple
                                selected={memberOptions.filter((o) => memberIds.includes(o.value))}
                                setSelected={(opts) => setMemberIds(opts.map((o) => o.value))}
                                options={membersLoading ? undefined : memberOptions}
                                caret
                                placeholder={tEditor('editor.nobodyNamed')}
                                searchPlaceholder={tEditor('editor.searchMembers')}
                            />
                        </FormField>
                        <FormField label={tEditor('editor.lists')} hint={projectId ? tEditor('editor.listsHint') : tEditor('editor.workspaceListsHint')}>
                            <Combobox
                                id="pm-review-step-lists"
                                multiple
                                selected={listOptions.filter((o) => listIds.includes(o.value))}
                                setSelected={(opts) => setListIds(opts.map((o) => o.value))}
                                options={lists.isLoading ? undefined : listOptions}
                                caret
                                placeholder={tEditor('editor.noLists')}
                                searchPlaceholder={tEditor('editor.searchLists')}
                            />
                        </FormField>
                        {error && (
                            <p role="alert" className="text-sm text-content-error">
                                {error}
                            </p>
                        )}
                    </div>
                </Modal.Body>
                <Modal.Footer>
                    <Modal.Actions>
                        <Button type="button" variant="secondary" text={tEditor('cancel')} onClick={onClose} />
                        <Button type="submit" variant="primary" text={tEditor('editor.save')} loading={saving} />
                    </Modal.Actions>
                </Modal.Footer>
            </Modal.Form>
        </Modal>
    );
}
