'use client';

/**
 * Cancel a booking (Inflect Business P08.3c), saying why from the closed
 * list. The time is freed at once and the customer's unused links stop
 * working; nothing is sent to the customer, so the seller tells them.
 */
import { useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { useCrmT } from '../_shared/use-crm-ui';
import { BOOKING_CANCEL_REASONS, type BookingCancelReason } from './bookings-ui';

export function CancelBookingModal({
    onClose,
    onCancel,
}: {
    onClose: () => void;
    /** Sends the cancellation. */
    onCancel: (reason: BookingCancelReason) => Promise<unknown>;
}) {
    const t = useCrmT();
    const [reason, setReason] = useState<BookingCancelReason>('SELLER_REQUEST');
    const [saving, setSaving] = useState(false);
    const options: ComboboxOption[] = useMemo(
        () => BOOKING_CANCEL_REASONS.map((r) => ({ value: r, label: t(`crm.bookings.cancelReason.${r}`) })),
        [t],
    );

    async function submit() {
        setSaving(true);
        await onCancel(reason);
        setSaving(false);
        // The outcome, a refusal included, is shown on the sheet, which reads the booking again.
        onClose();
    }

    const title = t('crm.bookings.cancel.title');
    const description = t('crm.bookings.cancel.description');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size="sm"
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <FormField label={t('crm.bookings.cancel.reason')}>
                    <Combobox
                        hideSearch
                        matchTriggerWidth
                        options={options}
                        selected={options.find((o) => o.value === reason) ?? null}
                        setSelected={(o) => {
                            if (o && (BOOKING_CANCEL_REASONS as readonly string[]).includes(o.value)) setReason(o.value as BookingCancelReason);
                        }}
                        id="crm-booking-cancel-reason"
                    />
                </FormField>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t('crm.bookings.cancel.keep')}
                    </Button>
                    <Button variant="destructive" onClick={() => void submit()} disabled={saving} loading={saving} id="crm-booking-cancel-confirm">
                        {t('crm.bookings.cancel.confirm')}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
