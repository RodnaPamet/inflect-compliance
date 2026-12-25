'use client';

/**
 * The webhook settings' dialogs (Islestone module A37d; Islestone's
 * `WebhooksSettings.tsx`, sub-phase 5.2c, same licensor; its owner decisions 653
 * to 656): add a webhook, change one, replace its signing secret, and the
 * secret itself, shown once. Loaded when the first of them opens.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { CopyButton } from '@/components/ui/copy-button';
import { FieldGroup } from '@/components/ui/field-group';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { ToggleGroup } from '@/components/ui/toggle-group';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { WEBHOOK_LIMITS, type WebhookData, type WebhookWithSecret } from '@/lib/pm/webhooks/types';

import { useWebhook, useWebhookWrites, type WebhookBody } from './use-webhooks';
import { WebhookEventsField } from './WebhookEventsField';

/** What the form holds: a project's webhook with none chosen yet is `''`. */
function WebhookFields({ value, onChange }: { value: WebhookBody; onChange: (next: WebhookBody) => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const { data } = useTenantSWR<Array<{ id: string; name: string; keyPrefix: string }>>(value.projectId === null ? null : '/pm/projects');
    const projects = useMemo<ComboboxOption[]>(() => (data ?? []).map((p) => ({ value: p.id, label: `${p.keyPrefix} · ${p.name}` })), [data]);
    return (
        <>
            <FormField label={t('name')} required>
                <Input id="pm-webhook-name" value={value.name} onChange={(e) => onChange({ ...value, name: e.target.value })} maxLength={WEBHOOK_LIMITS.nameMax} />
            </FormField>
            <FormField label={t('url')} required description={t('urlHint')}>
                <Input id="pm-webhook-url" type="url" value={value.url} onChange={(e) => onChange({ ...value, url: e.target.value })} maxLength={WEBHOOK_LIMITS.urlMax} placeholder={t('urlPlaceholder')} />
            </FormField>
            <FieldGroup title={t('scope')} description={value.projectId === null ? t('scopeWorkspaceHint') : t('scopeProjectHint')} gap="sm">
                <ToggleGroup
                    ariaLabel={t('scope')}
                    size="sm"
                    options={[
                        { value: 'workspace', label: t('scopeWorkspace') },
                        { value: 'project', label: t('scopeOneProject') },
                    ]}
                    selected={value.projectId === null ? 'workspace' : 'project'}
                    selectAction={(v) => onChange({ ...value, projectId: v === 'workspace' ? null : (value.projectId ?? '') })}
                />
                {value.projectId !== null && (
                    <Combobox
                        id="pm-webhook-project"
                        selected={projects.find((o) => o.value === value.projectId) ?? null}
                        setSelected={(o) => o && onChange({ ...value, projectId: o.value })}
                        options={projects}
                        caret
                        matchTriggerWidth
                        placeholder={t('chooseProject')}
                        buttonProps={{ 'aria-label': t('project'), className: 'w-full' }}
                    />
                )}
            </FieldGroup>
            <WebhookEventsField chosen={value.eventNames} onChange={(eventNames) => onChange({ ...value, eventNames })} />
        </>
    );
}

/** What the form itself refuses, before anything is sent. */
function useFormRefusal() {
    const t = useTranslations('modules.pm.webhooks');
    return (form: WebhookBody): string | null => {
        if (!form.name.trim()) return t('nameRequired');
        if (!form.url.trim().toLowerCase().startsWith('https://')) return t('urlHttps');
        if (form.projectId === '') return t('projectRequired');
        if (form.eventNames.length === 0) return t('eventRequired');
        return null;
    };
}

const trimmed = (form: WebhookBody): WebhookBody => ({ ...form, name: form.name.trim(), url: form.url.trim() });

function CreateWebhook({ onCreated, onClose }: { onCreated: (created: WebhookWithSecret) => void; onClose: () => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const writes = useWebhookWrites();
    const refusalOf = useFormRefusal();
    const [form, setForm] = useState<WebhookBody>({ name: '', url: '', eventNames: [], projectId: null });
    const submit = async () => {
        const refused = refusalOf(form);
        if (refused) return refused;
        const result = await writes.create(trimmed(form));
        if ('refusal' in result) return result.refusal;
        onCreated(result.created);
        return null;
    };
    return (
        <SettingsFormModal open onOpenChange={(v) => !v && onClose()} title={t('createTitle')} description={t('createHint')} submitLabel={t('createSubmit')} onSubmit={submit}>
            <WebhookFields value={form} onChange={setForm} />
        </SettingsFormModal>
    );
}

/** The form opens on the webhook's own read: its whole URL, and the version the change is sent on. */
function EditWebhook({ webhook, onClose }: { webhook: WebhookData; onClose: () => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const { data, error } = useWebhook(webhook.id);
    const writes = useWebhookWrites();
    const refusalOf = useFormRefusal();
    const [edited, setEdited] = useState<WebhookBody | null>(null);
    const form = edited ?? (data ? { name: data.name, url: data.url ?? '', eventNames: data.eventNames, projectId: data.project?.id ?? null } : null);
    const submit = async () => {
        if (!data || !form) return null;
        return refusalOf(form) ?? writes.update(data, trimmed(form));
    };
    return (
        <SettingsFormModal open onOpenChange={(v) => !v && onClose()} title={t('editTitle', { name: webhook.name })} submitLabel={t('editSubmit')} submitDisabled={!form} onSubmit={submit}>
            {form && <WebhookFields value={form} onChange={setEdited} />}
            {!form && <p className="text-sm text-content-muted">{error ? t('loadFailed') : t('loading')}</p>}
        </SettingsFormModal>
    );
}

function ReplaceSecret({ webhook, onReplaced, onClose }: { webhook: WebhookData; onReplaced: (created: WebhookWithSecret) => void; onClose: () => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const writes = useWebhookWrites();
    const submit = async () => {
        const result = await writes.replaceSecret(webhook);
        if ('refusal' in result) return result.refusal;
        onReplaced(result.created);
        return null;
    };
    return (
        <SettingsFormModal open onOpenChange={(v) => !v && onClose()} title={t('replaceTitle', { name: webhook.name })} submitLabel={t('replaceSecret')} onSubmit={submit}>
            <p className="text-sm">{t('replaceHint', { hours: WEBHOOK_LIMITS.previousSecretHours })}</p>
            <p className="text-sm text-content-muted">{t('replaceBody')}</p>
        </SettingsFormModal>
    );
}

/** The signing secret, shown once and forgotten when the dialog closes. */
function SecretShown({ created, onClose }: { created: WebhookWithSecret; onClose: () => void }) {
    const t = useTranslations('modules.pm.webhooks');
    const title = t('secretTitle', { name: created.webhook.name });
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!(typeof v === 'function' ? v(true) : v)) onClose();
            }}
            title={title}
            onClose={onClose}
        >
            <Modal.Header title={title} description={t('secretOnce')} />
            <Modal.Body>
                <div className="space-y-default" data-testid="pm-webhook-secret">
                    <div className="flex items-center gap-tight">
                        <code className="min-w-0 flex-1 break-all rounded-md border border-border-subtle bg-bg-subtle p-tight font-mono text-sm">{created.signingSecret}</code>
                        <CopyButton value={created.signingSecret} label={t('copySecret')} />
                    </div>
                    <p className="text-sm text-content-muted">{t('secretVerify')}</p>
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button type="button" variant="primary" text={t('secretDone')} onClick={onClose} />
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}

/** The form that is open, one at a time. */
export type WebhookDialog = { kind: 'create' } | { kind: 'edit' | 'replace'; webhook: WebhookData };

export interface WebhookDialogsProps {
    dialog: WebhookDialog | null;
    onDialogClose: () => void;
    /** The secret just made, shown once its form has closed. */
    created: WebhookWithSecret | null;
    onCreated: (created: WebhookWithSecret) => void;
    onSecretClose: () => void;
}

export function WebhookDialogs({ dialog, onDialogClose, created, onCreated, onSecretClose }: WebhookDialogsProps) {
    if (dialog?.kind === 'create') return <CreateWebhook onCreated={onCreated} onClose={onDialogClose} />;
    if (dialog?.kind === 'edit') return <EditWebhook key={dialog.webhook.id} webhook={dialog.webhook} onClose={onDialogClose} />;
    if (dialog?.kind === 'replace') return <ReplaceSecret webhook={dialog.webhook} onReplaced={onCreated} onClose={onDialogClose} />;
    return created && <SecretShown created={created} onClose={onSecretClose} />;
}
