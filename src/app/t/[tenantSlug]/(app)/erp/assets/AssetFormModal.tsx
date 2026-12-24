'use client';

/**
 * The frame of every fixed-asset dialog (Inflect Business P18): title and
 * description, the form, the refusal in place, Cancel and the one confirming
 * button. It is mounted when it opens and unmounted when it closes, so each
 * opening starts from a blank form with one command id of its own.
 */
import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';

export function AssetFormModal({
    id,
    title,
    description,
    confirmLabel,
    destructive = false,
    disabled = false,
    saving,
    error,
    onClose,
    onConfirm,
    size = 'md',
    children,
}: {
    id: string;
    title: string;
    description: string;
    confirmLabel: string;
    destructive?: boolean;
    disabled?: boolean;
    saving: boolean;
    error: string | null;
    onClose: () => void;
    onConfirm: () => void;
    size?: 'md' | 'lg' | 'xl';
    children?: ReactNode;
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
                        {t('erp.assetRegister.cancel')}
                    </Button>
                    <Button
                        variant={destructive ? 'destructive' : 'primary'}
                        onClick={onConfirm}
                        disabled={saving || disabled}
                        loading={saving}
                        id={`${id}-confirm`}
                    >
                        {confirmLabel}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
