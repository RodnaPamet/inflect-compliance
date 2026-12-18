'use client';

/**
 * Link a conversation to a customer (Inflect Business P08.2b): the account
 * it is about, the person who wrote, or both, among the records the reader
 * may see. A shared conversation is never linked to a private record; the
 * server says so. Linking changes only CRM's association: the mail stays as
 * it is.
 */
import { useCallback, useState } from 'react';
import { AsyncCombobox, type AsyncOption } from '@/components/ui/async-combobox';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { apiGet } from '@/lib/api-client';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import type { CrmMailThreadRow } from './inbox-ui';

type Choice = { id: string; name: string } | null;

export function LinkThreadModal({
    open,
    thread,
    onClose,
    onLink,
}: {
    open: boolean;
    thread: Pick<CrmMailThreadRow, 'account' | 'person'>;
    onClose: () => void;
    /** Sends the link; true when the server took it. */
    onLink: (link: { accountId: string | null; personId: string | null }) => Promise<boolean>;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [account, setAccount] = useState<Choice>(null);
    const [person, setPerson] = useState<Choice>(null);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    // Each opening starts from the conversation's links as they are.
    if (open && !wasOpen) {
        setWasOpen(true);
        setAccount(thread.account);
        setPerson(thread.person);
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const search = useCallback(
        async (path: 'accounts' | 'people', query: string, signal: AbortSignal): Promise<AsyncOption[]> => {
            const params = new URLSearchParams({ limit: '20' });
            if (query.trim()) params.set('q', query.trim());
            try {
                const page = await apiGet<{ items: Array<{ id: string; name?: string; fullName?: string }> }>(
                    apiUrl(`/crm/${path}?${params.toString()}`),
                    undefined,
                    { signal },
                );
                return page.items.map((r) => ({ value: r.id, label: r.name ?? r.fullName ?? r.id }));
            } catch {
                return [];
            }
        },
        [apiUrl],
    );

    async function save() {
        if (!account && !person) {
            setError(t('crm.inbox.link.needOne'));
            return;
        }
        setSaving(true);
        setError(null);
        const ok = await onLink({ accountId: account?.id ?? null, personId: person?.id ?? null });
        setSaving(false);
        if (!ok) setError(t('crm.inbox.link.failed'));
    }

    const title = t('crm.inbox.link.title');
    const description = t('crm.inbox.link.description');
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
                <div className="space-y-default">
                    <FormField label={t('crm.inbox.field.account')}>
                        <AsyncCombobox
                            id="crm-inbox-link-account"
                            value={account?.id ?? null}
                            initialOptions={thread.account ? [{ value: thread.account.id, label: thread.account.name }] : undefined}
                            onChange={(o) => setAccount(o ? { id: o.value, name: String(o.label) } : null)}
                            onSearch={(q, signal) => search('accounts', q, signal)}
                            placeholder={t('crm.inbox.link.accountPlaceholder')}
                            searchPlaceholder={t('crm.inbox.link.accountSearch')}
                            matchTriggerWidth
                        />
                    </FormField>
                    <FormField label={t('crm.inbox.field.person')}>
                        <AsyncCombobox
                            id="crm-inbox-link-person"
                            value={person?.id ?? null}
                            initialOptions={thread.person ? [{ value: thread.person.id, label: thread.person.name }] : undefined}
                            onChange={(o) => setPerson(o ? { id: o.value, name: String(o.label) } : null)}
                            onSearch={(q, signal) => search('people', q, signal)}
                            placeholder={t('crm.inbox.link.personPlaceholder')}
                            searchPlaceholder={t('crm.inbox.link.personSearch')}
                            matchTriggerWidth
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-inbox-link-error">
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
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-inbox-link-save">
                        {t('crm.inbox.link.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
