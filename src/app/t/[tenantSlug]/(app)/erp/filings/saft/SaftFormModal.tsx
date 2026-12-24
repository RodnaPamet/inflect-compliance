'use client';

/**
 * The frame of every SAF-T form (Inflect Business P19): title and
 * description, the form, the refusal in place, Cancel and the one confirming
 * button. A reader who may not change the record gets the same frame with
 * nothing to confirm. It is mounted when it opens, so each opening starts
 * from what was read.
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';

export function SaftFormModal({
    id,
    title,
    description,
    confirmLabel,
    readOnly = false,
    disabled = false,
    saving,
    error,
    onClose,
    onConfirm,
    children,
}: {
    id: string;
    title: string;
    description: string;
    confirmLabel: string;
    readOnly?: boolean;
    disabled?: boolean;
    saving: boolean;
    error: string | null;
    onClose: () => void;
    onConfirm: () => void;
    children?: ReactNode;
}) {
    const t = useTranslations('modules.erp.saft');
    return (
        <Modal
            showModal
            size="lg"
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-section" id={id}>
                    {children}
                </div>
            </Modal.Body>
            {/* Outside the part that scrolls, so a long form still shows why it was not sent. */}
            {error && (
                <p className="px-5 py-3 text-sm text-content-error" role="alert" id={`${id}-error`}>
                    {error}
                </p>
            )}
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t(readOnly ? 'close' : 'cancel')}
                    </Button>
                    {!readOnly && (
                        <Button variant="primary" onClick={onConfirm} disabled={saving || disabled} loading={saving} id={`${id}-confirm`}>
                            {confirmLabel}
                        </Button>
                    )}
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
