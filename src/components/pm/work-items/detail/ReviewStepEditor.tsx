'use client';

/**
 * One review step, added or edited (Islestone module A13d3; Islestone's
 * `StepEditorDialog` of `ReviewSteps.tsx`, same licensor): its name, whether
 * all of its reviewers or any one of them must sign off, the working days it
 * is due after it opens, and the people it names. A work item's review section
 * and a type's default steps (Settings) both open it.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState, type FormEvent } from 'react';

import { REVIEW_LIMITS } from '@/app-layer/domain/pm/review-steps';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import type { ReviewStepModeValue } from '@/lib/pm/work-items/types';

import type { ReviewStepDraft, ReviewWriteResult } from '../data/use-review';
import { memberLabel, useMembers } from '../data/use-work-config';

export function StepEditorDialog({
    initial,
    onClose,
    onSave,
}: {
    initial: ReviewStepDraft | null;
    onClose: () => void;
    onSave: (draft: ReviewStepDraft) => Promise<ReviewWriteResult>;
}) {
    const tEditor = useTranslations('modules.pm.workItems.review');
    const tItem = useTranslations('modules.pm.workItems');
    const { members, isLoading: membersLoading } = useMembers();
    const [name, setName] = useState(initial?.name ?? '');
    const [mode, setMode] = useState<ReviewStepModeValue>(initial?.mode ?? 'ALL');
    const [days, setDays] = useState(String(initial?.dueInWorkingDays ?? 3));
    const [memberIds, setMemberIds] = useState<string[]>(initial?.memberIds ?? []);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    const modeOptions: ComboboxOption[] = (['ALL', 'ANY'] as const).map((m) => ({ value: m, label: tEditor(`mode.${m}`) }));
    const memberOptions = useMemo<ComboboxOption[]>(
        () => members.map((m) => ({ value: m.id, label: memberLabel(m) ?? tItem('detail.unknownMember') })),
        [members, tItem],
    );

    const submit = async (e: FormEvent) => {
        e.preventDefault();
        const n = Number(days);
        if (!name.trim()) return setError(tEditor('editor.nameRequired'));
        if (!/^\d{1,2}$/.test(days) || n < REVIEW_LIMITS.minDueInWorkingDays || n > REVIEW_LIMITS.maxDueInWorkingDays) {
            return setError(tEditor('editor.daysInvalid', { max: REVIEW_LIMITS.maxDueInWorkingDays }));
        }
        if (memberIds.length === 0) return setError(tEditor('editor.nobody'));
        setSaving(true);
        const failure = await onSave({ name: name.trim(), mode, dueInWorkingDays: n, memberIds });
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
