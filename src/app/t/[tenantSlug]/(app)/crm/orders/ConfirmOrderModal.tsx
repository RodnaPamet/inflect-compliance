'use client';

/**
 * Record the customer's confirmation of a draft order (Inflect Business
 * P10.1b): how it arrived, when (never in the future, never before the
 * quote), and a note. The command names the version on screen and one
 * command id per opening, so a stale page is refused and a retry confirms
 * once.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { DatePicker } from '@/components/ui/date-picker/date-picker';
import { parseYMD, toYMD } from '@/components/ui/date-picker/date-utils';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import { crmSend } from '@/lib/crm/send';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { useCrmT } from '../_shared/use-crm-ui';
import { newQuoteCommandId, nowFields } from '../quotes/quote-ui';
import { confirmOrderBody, ORDER_CHANNEL_VALUES, ORDER_NOTE_MAX, type OrderWire } from './order-ui';

interface Draft {
    channel: string | null;
    day: string;
    time: string;
    note: string;
}

function freshDraft(): Draft {
    const now = nowFields();
    return { channel: null, day: now.day, time: now.time, note: '' };
}

export function ConfirmOrderModal({
    order,
    open,
    onClose,
    onDone,
    onStale,
}: {
    order: Pick<OrderWire, 'id' | 'version'>;
    open: boolean;
    onClose: () => void;
    onDone: () => void;
    /** The order changed since it was read: the sheet reads it again. */
    onStale: () => void;
}) {
    const t = useCrmT();
    const apiUrl = useTenantApiUrl();
    const [draft, setDraft] = useState<Draft>(freshDraft);
    const [commandId, setCommandId] = useState<string>(() => newQuoteCommandId('crm-order-confirm'));
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [wasOpen, setWasOpen] = useState(false);

    if (open && !wasOpen) {
        setWasOpen(true);
        setDraft(freshDraft());
        setCommandId(newQuoteCommandId('crm-order-confirm'));
        setError(null);
    }
    if (!open && wasOpen) setWasOpen(false);

    const channelOptions: ComboboxOption[] = ORDER_CHANNEL_VALUES.map((c) => ({ value: c, label: t(`crm.orders.channel.${c}`) }));

    async function submit() {
        const built = confirmOrderBody(draft, order.version, commandId);
        if (!built.ok) {
            setError(t(`crm.orders.confirm.need.${built.missing}`));
            return;
        }
        setSaving(true);
        setError(null);
        const result = await crmSend(apiUrl(`/crm/orders/${order.id}/confirm`), 'POST', built.body, t('crm.orders.confirm.failed'));
        setSaving(false);
        if (!result.ok) {
            setError(result.reason === 'CRM_STALE_VERSION' ? t('crm.orders.stale') : result.message);
            if (result.reason === 'CRM_STALE_VERSION') onStale();
            return;
        }
        onDone();
    }

    const title = t('crm.orders.confirm.title');
    const description = t('crm.orders.confirm.description');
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
                    <FormField label={t('crm.orders.field.channel')} required>
                        <Combobox
                            hideSearch
                            id="crm-order-confirm-channel"
                            options={channelOptions}
                            selected={channelOptions.find((o) => o.value === draft.channel) ?? null}
                            setSelected={(o) => setDraft((d) => ({ ...d, channel: o?.value ?? null }))}
                            matchTriggerWidth
                            buttonProps={{ className: 'w-full' }}
                            caret
                        />
                    </FormField>
                    <div className="grid grid-cols-1 gap-default md:grid-cols-2">
                        <FormField label={t('crm.orders.field.confirmedOn')} required>
                            <DatePicker
                                id="crm-order-confirm-day"
                                className="w-full"
                                align="start"
                                value={parseYMD(draft.day)}
                                onChange={(next) => setDraft((d) => ({ ...d, day: toYMD(next) ?? '' }))}
                            />
                        </FormField>
                        <FormField label={t('crm.orders.field.confirmedAt')} required>
                            <Input
                                id="crm-order-confirm-time"
                                type="time"
                                value={draft.time}
                                onChange={(e) => setDraft((d) => ({ ...d, time: e.target.value }))}
                            />
                        </FormField>
                    </div>
                    <FormField label={t('crm.orders.field.note')}>
                        <Textarea
                            id="crm-order-confirm-note"
                            value={draft.note}
                            onChange={(e) => setDraft((d) => ({ ...d, note: e.target.value }))}
                            rows={3}
                            maxLength={ORDER_NOTE_MAX}
                        />
                    </FormField>
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id="crm-order-confirm-error">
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
                    <Button variant="primary" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-order-confirm-submit">
                        {t('crm.orders.confirm.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
