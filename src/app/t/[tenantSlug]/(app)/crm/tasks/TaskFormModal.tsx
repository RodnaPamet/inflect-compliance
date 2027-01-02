'use client';

/**
 * Add a CRM task (Inflect Business P05.2): the account it is about, a title,
 * an optional description, the day it is due and, for a sales manager, who
 * does it (anybody else's task is their own). Each opening of the dialog
 * carries one create key, kept across retries, so a save sent twice still
 * makes one task.
 *
 * The deadline here is a calendar day, kept as a day in the workspace's
 * zone; a timed deadline is the API's.
 */
import { useCallback, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { UserCombobox } from '@/components/ui/user-combobox';
import { apiGet } from '@/lib/api-client';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newTaskCreateKey } from './task-ui';

interface Draft {
    accountId: string | null;
    title: string;
    description: string;
    dueOn: string;
    assigneeUserId: string | null;
}

/** The create body for a draft; the assignee is left out (the caller) unless a manager named one. */
export function taskCreateBody(draft: Draft, createKey: string, mayAssign: boolean): Record<string, unknown> {
    const description = draft.description.trim();
    return {
        accountId: draft.accountId,
        title: draft.title.trim(),
        ...(description ? { description } : {}),
        deadline: draft.dueOn ? { kind: 'DATE', on: draft.dueOn } : null,
        ...(mayAssign && draft.assigneeUserId ? { assigneeUserId: draft.assigneeUserId } : {}),
        createKey,
    };
}

export function TaskFormModal({
    account,
    mayAssign,
    open,
    onClose,
    onDone,
}: {
    /** The account the task is about, when the screen already names it. */
    account?: { id: string; name: string };
    /** Holds `crm.team_manage`: may give the task to someone else. */
    mayAssign: boolean;
    open: boolean;
    onClose: () => void;
    /** Called with the task as the server returned it. */
    onDone: (task: { id: string }) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const [draft, setDraft] = useState<Draft>({ accountId: null, title: '', description: '', dueOn: '', assigneeUserId: null });
    const [createKey, setCreateKey] = useState<string>(newTaskCreateKey);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    // Each opening starts afresh, with a new create key.
    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft({ accountId: account?.id ?? null, title: '', description: '', dueOn: '', assigneeUserId: null });
        setCreateKey(newTaskCreateKey());
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const searchAccounts = useCallback(
        async (query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ items: Array<{ id: string; name: string }> }>(apiUrl(`/crm/accounts?${params.toString()}`), undefined, { signal });
                return page.items.map((a) => ({ value: a.id, label: a.name }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    async function save() {
        if (!draft.accountId) {
            setError(t('crm.tasks.form.needAccount'));
            return;
        }
        if (!draft.title.trim()) {
            setError(t('crm.tasks.form.needTitle'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<{ task: { id: string } }>(
            apiUrl('/crm/tasks'),
            'POST',
            taskCreateBody(draft, createKey, mayAssign),
            t('crm.tasks.form.createFailed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onDone({ id: result.body.task.id });
    }

    const title = t('crm.tasks.form.newTitle');
    const description = t('crm.tasks.form.newDescription');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <div className="md:col-span-2">
                        <FormField label={t('crm.tasks.field.account')} required>
                            {account ? (
                                <p className="text-sm font-medium text-content-default" id="crm-task-new-account-fixed">
                                    {account.name}
                                </p>
                            ) : (
                                <AsyncCombobox
                                    id="crm-task-new-account"
                                    value={draft.accountId}
                                    onChange={(o) => setDraft((d) => ({ ...d, accountId: o?.value ?? null }))}
                                    onSearch={searchAccounts}
                                    placeholder={t('crm.tasks.form.accountPlaceholder')}
                                    searchPlaceholder={t('crm.tasks.form.accountSearch')}
                                    matchTriggerWidth
                                />
                            )}
                        </FormField>
                    </div>
                    <div className="md:col-span-2">
                        <FormField label={t('crm.tasks.field.title')} required>
                            <Input
                                id="crm-task-new-title"
                                value={draft.title}
                                onChange={(e) => setDraft((d) => ({ ...d, title: e.target.value }))}
                                maxLength={300}
                            />
                        </FormField>
                    </div>
                    <div className="md:col-span-2">
                        <FormField label={t('crm.tasks.field.description')}>
                            <Textarea
                                id="crm-task-new-description"
                                value={draft.description}
                                onChange={(e) => setDraft((d) => ({ ...d, description: e.target.value }))}
                                rows={3}
                                maxLength={10_000}
                            />
                        </FormField>
                    </div>
                    <FormField label={t('crm.tasks.field.due')} description={t('crm.tasks.form.dueHint')}>
                        <DatePicker
                            id="crm-task-new-due"
                            className="w-full"
                            clearable
                            align="start"
                            value={parseYMD(draft.dueOn)}
                            onChange={(next) => setDraft((d) => ({ ...d, dueOn: toYMD(next) ?? '' }))}
                        />
                    </FormField>
                    {mayAssign && (
                        <FormField label={t('crm.tasks.field.assignee')} description={t('crm.tasks.form.assigneeHint')}>
                            <UserCombobox
                                tenantSlug={tenantSlug}
                                seatsOf="CRM"
                                id="crm-task-new-assignee"
                                selectedId={draft.assigneeUserId}
                                placeholder={t('crm.tasks.form.assigneePlaceholder')}
                                onChange={(userId) => setDraft((d) => ({ ...d, assigneeUserId: userId }))}
                            />
                        </FormField>
                    )}
                    {error && (
                        <p className="text-sm text-content-error md:col-span-2" role="alert" id="crm-task-new-error">
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-task-new-save">
                        {t('crm.tasks.form.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
