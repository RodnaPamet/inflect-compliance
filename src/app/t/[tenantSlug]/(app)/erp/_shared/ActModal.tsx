'use client';

/**
 * The frame every stock form shares (Inflect Business P25.2c): title, body,
 * the refusal beside the buttons that caused it, Cancel, and the one act.
 * It is mounted while open, so each opening starts blank with a command of
 * its own (`useErpAct`), and a refusal keeps everything that was typed.
 */
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { useErpT, type ErpAct } from './use-erp-ui';

export function ActModal({
    id, title, description, confirm, act, onConfirm, onClose, disabled = false, children,
}: {
    id: string;
    title: string;
    description: string;
    /** The act's own words: "Add warehouse". */
    confirm: string;
    act: Pick<ErpAct, 'saving' | 'error'>;
    onConfirm: () => void;
    onClose: () => void;
    disabled?: boolean;
    children?: ReactNode;
}) {
    const t = useErpT();
    return (
        <Modal showModal setShowModal={(next) => { if (!next && !act.saving) onClose(); }} title={title} description={description}>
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
                        {t('erp.inventory.cancel')}
                    </Button>
                    <Button variant="primary" onClick={onConfirm} disabled={act.saving || disabled} loading={act.saving} id={`${id}-confirm`}>
                        {confirm}
                    </Button>
                </Modal.Actions>
            </Modal.Footer>
        </Modal>
    );
}
