'use client';

/**
 * The frame every sales order dialog shares (Inflect Business P25.3d2): what
 * the act is, the fields, the refusal as the server gave it, and the two
 * buttons. It closes on neither while a request is on its way.
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';

export function ActDialog({
    id,
    title,
    description,
    confirmLabel,
    keepLabel,
    danger = false,
    size = 'md',
    saving,
    error,
    onConfirm,
    onClose,
    children,
}: {
    id: string;
    title: string;
    description: string;
    confirmLabel: string;
    /** The way out; "Cancel" unless cancelling is itself the act. */
    keepLabel?: string;
    danger?: boolean;
    size?: 'md' | 'lg' | 'xl';
    saving: boolean;
    error: string | null;
    onConfirm: () => void;
    onClose: () => void;
    children: ReactNode;
}) {
    const t = useTranslations('modules');
    return (
        <Modal
            showModal
            setShowModal={(next) => {
                if (!next && !saving) onClose();
            }}
            title={title}
            description={description}
            size={size}
        >
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default" id={id}>
                    {children}
                    {error && (
                        <p className="text-sm text-content-error" role="alert" id={`${id}-error`}>
                            {error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {keepLabel ?? t('erp.salesOrders.dismiss')}
                    </Button>
                    <Button variant={danger ? 'destructive' : 'primary'} onClick={onConfirm} disabled={saving} loading={saving} id={`${id}-submit`}>
                        {confirmLabel}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
