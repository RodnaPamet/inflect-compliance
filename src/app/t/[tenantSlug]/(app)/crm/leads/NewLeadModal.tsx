'use client';

/**
 * Record a lead by hand (Inflect Business P03.2b): an enquiry taken on the
 * phone or at a meeting. It is a seller's lead, owned by whoever records it,
 * and its source is MANUAL, set by the server and never by the form.
 *
 * Each opening of the dialog carries one idempotency key, so a second press of
 * Save, or a retry after a dropped answer, returns the lead the first one made
 * instead of making another.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { crmSend } from '../_shared/crm-ui';
import { useCrmT } from '../_shared/use-crm-ui';

interface Draft {
    personName: string;
    companyName: string;
    email: string;
    phone: string;
    companyNumber: string;
    message: string;
}

const EMPTY: Draft = { personName: '', companyName: '', email: '', phone: '', companyNumber: '', message: '' };

function newKey(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? `manual-${crypto.randomUUID()}`
        : `manual-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

const orNull = (v: string): string | null => (v.trim() ? v.trim() : null);

export function NewLeadModal({
    open,
    onClose,
    onCreated,
}: {
    open: boolean;
    onClose: () => void;
    onCreated: (leadId: string) => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<Draft>(EMPTY);
    const [key, setKey] = useState<string>(newKey);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(open);

    // A fresh opening is a fresh lead: new draft, new key.
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) {
            setDraft(EMPTY);
            setKey(newKey());
            setError(null);
        }
    }

    const set = (field: keyof Draft) => (e: { target: { value: string } }) =>
        setDraft((d) => ({ ...d, [field]: e.target.value }));
    const named = Boolean(draft.personName.trim() || draft.companyName.trim());

    async function save() {
        if (!named) {
            setError(t('crm.leads.new.needName'));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<{ id: string }>(
            apiUrl('/crm/leads'),
            'POST',
            {
                personName: orNull(draft.personName),
                companyName: orNull(draft.companyName),
                email: orNull(draft.email),
                phone: orNull(draft.phone),
                companyNumber: orNull(draft.companyNumber),
                message: orNull(draft.message),
                submissionKey: key,
            },
            t('crm.leads.new.failed'),
        );
        setSaving(false);
        if (!result.ok) {
            setError(result.message);
            return;
        }
        onCreated(result.body.id);
    }

    const title = t('crm.leads.new.title');
    return (
        <Modal
            showModal={open}
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={t('crm.leads.new.description')}
        >
            <Modal.Header title={title} description={t('crm.leads.new.description')} />
            <Modal.Body>
                <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                    <FormField label={t('crm.leads.field.personName')}>
                        <Input id="crm-lead-new-person" value={draft.personName} onChange={set('personName')} maxLength={300} />
                    </FormField>
                    <FormField label={t('crm.leads.field.companyName')}>
                        <Input id="crm-lead-new-company" value={draft.companyName} onChange={set('companyName')} maxLength={300} />
                    </FormField>
                    <FormField label={t('crm.leads.field.email')}>
                        <Input id="crm-lead-new-email" type="email" value={draft.email} onChange={set('email')} maxLength={320} />
                    </FormField>
                    <FormField label={t('crm.leads.field.phone')}>
                        <Input id="crm-lead-new-phone" type="tel" value={draft.phone} onChange={set('phone')} maxLength={64} />
                    </FormField>
                    <FormField label={t('crm.leads.field.companyNumber')}>
                        <Input id="crm-lead-new-company-number" value={draft.companyNumber} onChange={set('companyNumber')} maxLength={64} />
                    </FormField>
                </div>
                <div className="mt-default">
                    <FormField label={t('crm.leads.field.enquiry')}>
                        <Textarea id="crm-lead-new-message" value={draft.message} onChange={set('message')} rows={4} maxLength={10_000} />
                    </FormField>
                </div>
                {error && (
                    <p className="mt-default text-sm text-content-error" role="alert">
                        {error}
                    </p>
                )}
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-lead-new-save">
                        {t('crm.leads.new.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
