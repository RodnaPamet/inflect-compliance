'use client';

/**
 * Connects a team mailbox or a calendar (Inflect Business P08.1b): its kind,
 * the team's name for it and its address. The provider is the synthetic one,
 * the only one this deployment offers, so it is named, not chosen. The
 * connection starts with the least access its kind has (message headers, or
 * free and busy times); the dialog stays open on a refusal so what was typed
 * is not lost.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import {
    CHANNEL_ADDRESS_MAX,
    CHANNEL_KIND_VALUES,
    CHANNEL_LABEL_MAX,
    CHANNELS_PATH,
    createChannelBody,
    type ChannelDetailWire,
    type ChannelKindValue,
} from './channel-settings-ui';

export function AddChannelModal({
    onClose,
    onAdded,
}: {
    onClose: () => void;
    onAdded: (connection: ChannelDetailWire) => void;
}) {
    const t = useTranslations('modules');
    const apiUrl = useTenantApiUrl();
    const [kind, setKind] = useState<ChannelKindValue | null>('MAILBOX');
    const [label, setLabel] = useState('');
    const [address, setAddress] = useState('');
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function save() {
        const built = createChannelBody({ kind, connectionLabel: label, channelAddress: address });
        if (!built.ok) {
            setError(
                built.missing === 'kind'
                    ? t('crm.settings.channels.needKind')
                    : built.missing === 'label'
                      ? t('crm.settings.nameRequired')
                      : t('crm.settings.channels.needAddress'),
            );
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend<ChannelDetailWire>(apiUrl(CHANNELS_PATH), 'POST', built.body, t('crm.settings.saveFailed'));
        setSaving(false);
        if (result.ok) onAdded(result.body);
        else setError(result.message);
    }

    const title = t('crm.settings.channels.addTitle');
    const description = t('crm.settings.channels.addBody');
    return (
        <Modal
            showModal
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
                    <FormField label={t('crm.settings.channels.kindLabel')} required>
                        <RadioGroup
                            value={kind ?? ''}
                            onValueChange={(v) => setKind((CHANNEL_KIND_VALUES as readonly string[]).includes(v) ? (v as ChannelKindValue) : null)}
                            className="space-y-compact"
                            id="crm-channels-kind"
                        >
                            {CHANNEL_KIND_VALUES.map((value) => (
                                <label key={value} className="flex cursor-pointer items-start gap-compact text-sm">
                                    <RadioGroupItem value={value} id={`crm-channels-kind-${value}`} />
                                    <span className="space-y-tight">
                                        <span className="block font-medium text-content-default">
                                            {t(`crm.settings.channels.kindName.${value}` as Parameters<typeof t>[0])}
                                        </span>
                                        <span className="block text-content-muted">
                                            {t(`crm.settings.channels.kindHint.${value}` as Parameters<typeof t>[0])}
                                        </span>
                                    </span>
                                </label>
                            ))}
                        </RadioGroup>
                    </FormField>
                    <FormField label={t('crm.settings.channels.labelField')} required>
                        <Input
                            id="crm-channels-label"
                            value={label}
                            maxLength={CHANNEL_LABEL_MAX}
                            autoComplete="off"
                            onChange={(e) => setLabel(e.target.value)}
                        />
                    </FormField>
                    <FormField label={t('crm.settings.channels.addressField')} description={t('crm.settings.channels.addressHint')} required>
                        <Input
                            id="crm-channels-address"
                            type="email"
                            value={address}
                            maxLength={CHANNEL_ADDRESS_MAX}
                            autoComplete="off"
                            onChange={(e) => setAddress(e.target.value)}
                        />
                    </FormField>
                    <p className="text-sm text-content-muted" id="crm-channels-provider">
                        {t('crm.settings.channels.providerLine', {
                            provider: t('crm.settings.channels.providerName.SYNTHETIC'),
                        })}
                    </p>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-channels-add-error">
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
                    <Button variant="primary" onClick={() => void save()} disabled={saving} loading={saving} id="crm-channels-add-save">
                        {t('crm.settings.channels.addSave')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
