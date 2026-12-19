'use client';

/**
 * WHAT A CLIENT SAYS AN ITEM IS (Infleqt Audit 4Um, #6456; owner decisions
 * 152-153): the description field of the upload and link forms, and the
 * dialog in which an item's adder changes it while the item could still be
 * removed. The server holds the 500 characters and the rule; the page offers
 * the dialog only where an item's `canEditDescription` says so.
 */
import { useState } from 'react';
import { useTranslations } from 'next-intl';

import { Button } from '@/components/ui/button';
import { FormField } from '@/components/ui/form-field';
import { Modal } from '@/components/ui/modal';
import { Textarea } from '@/components/ui/textarea';
import type { RequestItem } from '@/components/evidence-requests/RequestItemList';

import type { Act } from './ClientRequestDetail';

/** What the client says an item is, at most 500 characters (Infleqt Audit 4Um). */
export const ITEM_DESCRIPTION_MAX = 500;

export function ItemDescriptionField({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
    const t = useTranslations('clientRequests');
    return (
        <FormField
            label={t('itemDescriptionLabel')}
            description={t('itemDescriptionHint', { max: ITEM_DESCRIPTION_MAX, left: ITEM_DESCRIPTION_MAX - value.length })}
        >
            <Textarea id={id} value={value} rows={2} maxLength={ITEM_DESCRIPTION_MAX} onChange={(e) => onChange(e.target.value)} />
        </FormField>
    );
}

/**
 * Change an item's description (Infleqt Audit 4Um, decision 153): offered to
 * its adder while it could still be removed. Saving it empty clears it.
 */
export function DescribeItemDialog({ item, onClose, onAct }: { item: RequestItem; onClose: () => void; onAct: Act }) {
    const t = useTranslations('clientRequests');
    const [text, setText] = useState(item.description ?? '');
    const [busy, setBusy] = useState(false);
    const unchanged = text.trim() === (item.description ?? '');
    const save = async () => {
        if (unchanged) {
            onClose();
            return;
        }
        setBusy(true);
        const ok = await onAct(
            `/items/${encodeURIComponent(item.id)}/description`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ description: text.trim() || null }),
            },
            t('describeFailed'),
        );
        setBusy(false);
        if (ok) onClose();
    };
    return (
        <Modal
            showModal
            setShowModal={(v) => {
                if (!v && !busy) onClose();
            }}
            size="sm"
            title={t('describeTitle', { title: item.title })}
            preventDefaultClose={busy}
        >
            <Modal.Header title={t('describeTitle', { title: item.title })} />
            <Modal.Body>
                <form
                    className="space-y-default"
                    id="client-request-describe-form"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void save();
                    }}
                >
                    <ItemDescriptionField id="client-request-describe-text" value={text} onChange={setText} />
                </form>
            </Modal.Body>
            <Modal.Actions>
                <Button variant="ghost" size="sm" onClick={onClose} disabled={busy} id="client-request-describe-back">
                    {t('back')}
                </Button>
                <Button variant="primary" size="sm" loading={busy} disabled={busy} onClick={() => void save()} id="client-request-describe-save">
                    {t('describeSave')}
                </Button>
            </Modal.Actions>
        </Modal>
    );
}
