'use client';

/**
 * The frame every stock and sales order dialog shares (Inflect Business
 * P25.2c): title, body, the refusal beside the buttons that caused it, the
 * way out, and the one act. It is mounted while open, so each opening starts
 * blank with a command of its own (`useErpAct`, `useOrderAct`), a refusal
 * keeps everything that was typed, and it closes on neither button while a
 * request is on its way.
 */
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { useErpT, type ErpAct } from './use-erp-ui';

export function ActModal({
    id, title, description, confirm, dismiss, danger = false, size = 'md', act, onConfirm, onClose, disabled = false, children,
}: {
    id: string;
    title: string;
    description: string;
    /** The act's own words: "Add warehouse". */
    confirm: string;
    /** The way out; "Cancel" unless cancelling is itself the act. */
    dismiss?: string;
    /** The act cannot be taken back. */
    danger?: boolean;
    size?: 'md' | 'lg' | 'xl';
    act: Pick<ErpAct, 'saving' | 'error'>;
    onConfirm: () => void;
    onClose: () => void;
    disabled?: boolean;
    children?: ReactNode;
}) {
    const t = useErpT();
    return (
        <Modal showModal setShowModal={(next) => { if (!next && !act.saving) onClose(); }} title={title} description={description} size={size}>
            <Modal.Header title={title} description={description} />
            <Modal.Body>
                <div className="space-y-default" id={id}>
                    {children}
                    {act.error && (
                        <p className="text-sm text-content-error" role="alert" id={`${id}-error`}>
                            {act.error}
                        </p>
                    )}
                </div>
            </Modal.Body>
            <Modal.Footer>
                <Modal.Actions>
                    <Button variant="ghost" onClick={onClose} disabled={act.saving}>
                        {dismiss ?? t('erp.inventory.cancel')}
                    </Button>
                    <Button variant={danger ? 'destructive' : 'primary'} onClick={onConfirm} disabled={act.saving || disabled} loading={act.saving} id={`${id}-confirm`}>
                        {confirm}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
