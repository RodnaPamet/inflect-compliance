'use client';

/**
 * Create or edit an evidence request (#6039; owner decisions 10, 2026-12-01).
 *
 * Creating offers two endings: **Save as draft** (nobody is told; only people
 * doing audit fieldwork see it) and **Request** (it goes to the people asked,
 * after the email question). Editing saves the changed fields; a request that
 * is out with the client stays out.
 *
 * The pickers keep the rules the server holds: at most five on each side, and
 * nobody on both. The caller is always a requester on a new request, so the
 * requester picker offers up to four more. Whether each person may stand on
 * their side (fieldwork; evidence upload) is the server's question, and its
 * answer is shown if it refuses.
 */
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { UserCombobox } from '@/components/ui/user-combobox';
import { useContentText } from '@/lib/content-i18n/use-content-text';
import { useCurrentUserId, useTenantApiUrl } from '@/lib/tenant-context-provider';
import { checklistPromptText } from '@/app/t/[tenantSlug]/(app)/audits/_lib/checklist-prompt';

import { EmailChoiceModal } from './EmailChoiceModal';
import {
    EVIDENCE_REQUESTS_ENDPOINT,
    MAX_PEOPLE_PER_SIDE,
    refusalMessage,
    type EvidenceRequestRow,
} from './request-types';

export interface ChecklistItemChoice {
    id: string;
    prompt: string;
}

interface FormState {
    title: string;
    description: string;
    dueDate: string;
    requesterIds: string[];
    requesteeIds: string[];
    auditChecklistItemId: string;
}

const EMPTY: FormState = { title: '', description: '', dueDate: '', requesterIds: [], requesteeIds: [], auditChecklistItemId: '' };

export function RequestFormModal({
    open,
    setOpen,
    tenantSlug,
    auditId,
    checklistItems = [],
    existing,
    onSaved,
}: {
    open: boolean;
    setOpen: (open: boolean) => void;
    tenantSlug: string;
    auditId: string;
    checklistItems?: ChecklistItemChoice[];
    /** Editing this request; absent, a new one is created. */
    existing?: EvidenceRequestRow;
    onSaved: (row: EvidenceRequestRow) => void;
}) {
    const t = useTranslations('audits');
    const tc = useContentText();
    const apiUrl = useTenantApiUrl();
    const me = useCurrentUserId();
    const editing = existing !== undefined;

    const [form, setForm] = useState<FormState>(EMPTY);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [askEmail, setAskEmail] = useState(false);

    useEffect(() => {
        if (!open) return;
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setForm(
            existing
                ? {
                      title: existing.title,
                      description: existing.description ?? '',
                      dueDate: existing.dueDate ? existing.dueDate.slice(0, 10) : '',
                      requesterIds: existing.requesters.map((p) => p.id),
                      requesteeIds: existing.requestees.map((p) => p.id),
                      auditChecklistItemId: existing.checklistItem?.id ?? '',
                  }
                : EMPTY,
        );
        setError('');
        setAskEmail(false);
    }, [open, existing]);

    const update = <K extends keyof FormState>(key: K, value: FormState[K]) => setForm((f) => ({ ...f, [key]: value }));

    const checklistOptions = useMemo<ComboboxOption[]>(
        () => [
            { value: '', label: t('evidenceRequests.form.none') },
            ...checklistItems.map((i) => ({ value: i.id, label: checklistPromptText(i.prompt, tc) })),
        ],
        [checklistItems, t, tc],
    );

    // On a new request the caller is a requester already; the picker holds the others.
    const otherRequesterCap = editing ? MAX_PEOPLE_PER_SIDE : MAX_PEOPLE_PER_SIDE - 1;
    const requesterPicks = editing ? form.requesterIds : form.requesterIds.filter((id) => id !== me);
    const allRequesters = editing ? form.requesterIds : [me, ...requesterPicks];

    const canSave = form.title.trim().length > 0 && !busy && (!editing || form.requesterIds.length > 0);

    function body(extra: Record<string, unknown>) {
        return {
            title: form.title.trim(),
            description: form.description.trim() || null,
            dueDate: form.dueDate || null,
            auditChecklistItemId: form.auditChecklistItemId || null,
            requesteeIds: form.requesteeIds,
            requesterIds: editing ? form.requesterIds : requesterPicks,
            ...extra,
        };
    }

    async function send(extra: Record<string, unknown>) {
        setBusy(true);
        setError('');
        try {
            const res = existing
                ? await fetch(apiUrl(`${EVIDENCE_REQUESTS_ENDPOINT}/${encodeURIComponent(existing.id)}`), {
                      method: 'PATCH',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(body({})),
                  })
                : await fetch(apiUrl(EVIDENCE_REQUESTS_ENDPOINT), {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json' },
                      body: JSON.stringify(body({ auditId, ...extra })),
                  });
            if (!res.ok) {
                setError(await refusalMessage(res, t('evidenceRequests.form.failed')));
                setAskEmail(false);
                return;
            }
            const row = (await res.json()) as EvidenceRequestRow;
            setAskEmail(false);
            setOpen(false);
            onSaved(row);
        } catch {
            setError(t('evidenceRequests.form.failed'));
            setAskEmail(false);
        } finally {
            setBusy(false);
        }
    }

    function submit(e: FormEvent) {
        e.preventDefault();
        if (!canSave) return;
        if (editing) void send({});
        else void send({ open: false });
    }

    function request() {
        if (!canSave) return;
        if (form.requesteeIds.length === 0) {
            setError(t('evidenceRequests.form.needRequestee'));
            return;
        }
        setAskEmail(true);
    }

    return (
        <>
            <Modal
                showModal={open && !askEmail}
                setShowModal={(v) => {
                    if (!v && !busy && !askEmail) setOpen(false);
                }}
                size="md"
                title={editing ? t('evidenceRequests.form.editTitle') : t('evidenceRequests.form.newTitle')}
                description={t('evidenceRequests.form.description')}
                preventDefaultClose={busy}
            >
                <Modal.Header
                    title={editing ? t('evidenceRequests.form.editTitle') : t('evidenceRequests.form.newTitle')}
                    description={t('evidenceRequests.form.description')}
                />
                <Modal.Form id="evidence-request-form" onSubmit={submit}>
                    <Modal.Body>
                        {error && (
                            <div
                                className="mb-4 rounded-lg border border-border-error bg-bg-error px-3 py-2 text-sm text-content-error"
                                id="evidence-request-form-error"
                                role="alert"
                            >
                                {error}
                            </div>
                        )}
                        <fieldset disabled={busy} className="m-0 space-y-default border-0 p-0">
                            <FormField label={t('evidenceRequests.form.labelTitle')} required>
                                <Input
                                    id="evidence-request-title"
                                    value={form.title}
                                    maxLength={200}
                                    placeholder={t('evidenceRequests.form.placeholderTitle')}
                                    onChange={(e) => update('title', e.target.value)}
                                    autoComplete="off"
                                    required
                                />
                            </FormField>
                            <FormField label={t('evidenceRequests.form.labelDescription')}>
                                <Textarea
                                    id="evidence-request-description"
                                    rows={3}
                                    maxLength={5000}
                                    value={form.description}
                                    placeholder={t('evidenceRequests.form.placeholderDescription')}
                                    onChange={(e) => update('description', e.target.value)}
                                />
                            </FormField>
                            <div className="grid grid-cols-1 gap-default sm:grid-cols-2">
                                <FormField label={t('evidenceRequests.form.labelDue')}>
                                    <DatePicker
                                        id="evidence-request-due"
                                        value={parseYMD(form.dueDate)}
                                        onChange={(next) => update('dueDate', toYMD(next) ?? '')}
                                        clearable
                                    />
                                </FormField>
                                {checklistItems.length > 0 && (
                                    <FormField label={t('evidenceRequests.form.labelChecklistItem')}>
                                        <Combobox
                                            id="evidence-request-checklist-item"
                                            options={checklistOptions}
                                            selected={checklistOptions.find((o) => o.value === form.auditChecklistItemId) ?? null}
                                            setSelected={(o) => update('auditChecklistItemId', o?.value ?? '')}
                                            matchTriggerWidth
                                            forceDropdown
                                            buttonProps={{ className: 'w-full' }}
                                            caret
                                        />
                                    </FormField>
                                )}
                            </div>
                            <FormField
                                label={t('evidenceRequests.form.labelRequesters')}
                                hint={t('evidenceRequests.form.requestersHint')}
                            >
                                <UserCombobox
                                    id="evidence-request-requesters"
                                    tenantSlug={tenantSlug}
                                    multiple
                                    selectedIds={requesterPicks}
                                    maxSelected={otherRequesterCap}
                                    // Nobody stands on both sides; on a new request the caller is implied.
                                    filter={(m) => !form.requesteeIds.includes(m.id) && (editing || m.id !== me)}
                                    onChange={(ids) => update('requesterIds', ids)}
                                    forceDropdown
                                    matchTriggerWidth
                                />
                            </FormField>
                            <FormField
                                label={t('evidenceRequests.form.labelRequestees')}
                                hint={t('evidenceRequests.form.requesteesHint')}
                            >
                                <UserCombobox
                                    id="evidence-request-requestees"
                                    tenantSlug={tenantSlug}
                                    // Only the people a request may be asked of: in an
                                    // audit firm's client workspace, its Clients (3d).
                                    audience="evidence-requestee"
                                    multiple
                                    selectedIds={form.requesteeIds}
                                    maxSelected={MAX_PEOPLE_PER_SIDE}
                                    filter={(m) => !allRequesters.includes(m.id)}
                                    onChange={(ids) => update('requesteeIds', ids)}
                                    forceDropdown
                                    matchTriggerWidth
                                />
                            </FormField>
                        </fieldset>
                    </Modal.Body>
                    <Modal.Actions>
                        <Button variant="ghost" size="sm" onClick={() => setOpen(false)} disabled={busy} id="evidence-request-cancel">
                            {t('evidenceRequests.form.cancel')}
                        </Button>
                        {!editing && (
                            <Button type="submit" variant="secondary" size="sm" disabled={!canSave} id="evidence-request-save-draft">
                                {t('evidenceRequests.form.saveDraft')}
                            </Button>
                        )}
                        {/* One primary: Save when editing, Request when creating. */}
                        <Button
                            type={editing ? 'submit' : 'button'}
                            variant="primary"
                            size="sm"
                            disabled={!canSave}
                            onClick={editing ? undefined : request}
                            id={editing ? 'evidence-request-save' : 'evidence-request-request'}
                        >
                            {busy
                                ? t('evidenceRequests.form.saving')
                                : editing
                                  ? t('evidenceRequests.form.save')
                                  : t('evidenceRequests.form.request')}
                        </Button>
                    </Modal.Actions>
                </Modal.Form>
            </Modal>
            <EmailChoiceModal
                open={askEmail}
                count={1}
                busy={busy}
                onChoose={(notifyByEmail) => void send({ open: true, notifyByEmail })}
                onClose={() => setAskEmail(false)}
            />
        </>
    );
}
