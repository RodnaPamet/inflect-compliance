'use client';

/**
 * One name, one save (Inflect Business P04.2c): a new pipeline, a new stage
 * and a stage's new name all ask only for a name, so one dialog serves the
 * three, with the words the caller gives it. The caller sends the change and
 * answers with the sentence to show, or null when it was saved; the dialog
 * stays open on a refusal so the name typed is not lost.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';

export function SettingsNameModal({
    open,
    title,
    description,
    label,
    initialName,
    maxLength,
    onClose,
    onSubmit,
}: {
    open: boolean;
    title: string;
    description: string;
    label: string;
    initialName: string;
    maxLength: number;
    onClose: () => void;
    onSubmit: (name: string) => Promise<string | null>;
}) {
    const t = useTranslations('modules');
    const [name, setName] = useState(initialName);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        if (!name.trim()) {
            setError(t('crm.settings.nameRequired'));
            return;
        }
        setSaving(true);
        setError(null);
        const failure = await onSubmit(name.trim());
        setSaving(false);
        if (failure) setError(failure);
    }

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
                <form
                    className="space-y-default"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <FormField label={label} required>
                        <Input
                            id="crm-settings-name"
                            value={name}
                            maxLength={maxLength}
                            autoComplete="off"
                            onChange={(e) => setName(e.target.value)}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-settings-name-error">
                            {error}
                        </p>
                    )}
                </form>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.common.cancel')}
                    </Button>
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-settings-name-save">
                        {t('crm.settings.save')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
