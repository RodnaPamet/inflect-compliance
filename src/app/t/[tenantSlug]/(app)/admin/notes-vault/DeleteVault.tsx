'use client';

/** Asks for the workspace's short name before the vault is deleted. */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { apiDelete, ApiClientError } from '@/lib/api-client';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';

export function DeleteVault({
    count,
    onClose,
    onDeleted,
}: {
    readonly count: number;
    readonly onClose: () => void;
    readonly onDeleted: () => Promise<void>;
}) {
    const t = useTranslations('admin');
    const tCommon = useTranslations('common');
    const apiUrl = useTenantApiUrl();
    const { tenantSlug } = useTenantContext();
    const [typed, setTyped] = useState('');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const title = t('notesVault.delete.title');
    const description = t('notesVault.delete.body', { count });

    const remove = async () => {
        setBusy(true);
        setError(null);
        try {
            await apiDelete(apiUrl('/admin/notes-vault'));
        } catch (e) {
            setBusy(false);
            setError((e instanceof ApiClientError && e.reason) || t('notesVault.delete.failed'));
            return;
        }
        onClose();
        await onDeleted();
    };

    return (
        <Modal
            showModal
            setShowModal={(open) => {
                if (!open) onClose();
            }}
            preventDefaultClose={busy}
            size="sm"
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Form
                onSubmit={(e) => {
                    e.preventDefault();
                    if (typed.trim() === tenantSlug && !busy) void remove();
                }}
            >
                <Modal.Body>
                    <div className="space-y-default">
                        <FormField label={t('notesVault.delete.type', { word: tenantSlug })} required>
                            <Input id="notes-vault-delete-word" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" />
                        </FormField>
                        {error !== null && <InlineNotice variant="error">{error}</InlineNotice>}
                    </div>
                </Modal.Body>
                <Modal.Actions>
                    <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onClose}>
                        {tCommon('cancel')}
                    </Button>
                    <Button
                        type="submit"
                        variant="destructive"
                        size="sm"
                        id="notes-vault-delete-confirm"
                        disabled={typed.trim() !== tenantSlug}
                        loading={busy}
                    >
                        {t('notesVault.delete.button')}
                    </Button>
                </Modal.Actions>
            </Modal.Form>
        </Modal>
    );
}
