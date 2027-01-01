'use client';

/**
 * Approving a prepared change or policy (Inflect Business P26). The request
 * names the version and the exact content on screen, so what is approved is
 * what the person read.
 */
import type { ReactNode } from 'react';
import { useErpT } from '../_shared/use-erp-ui';
import { useValueSend } from './use-value-send';
import { ValueFormModal } from './ValueFormModal';

export interface DecisionModalProps {
    id: string;
    title: string;
    /** The record's own address; the decision is posted under it. */
    path: string;
    record: { version: number; contentHash: string };
    onClose: () => void;
    onStale: () => void;
    onDone: () => void;
}

export function ApproveModal({ id, title, description, path, record, onClose, onStale, onDone, children }: DecisionModalProps & { description: string; children?: ReactNode }) {
    const t = useErpT();
    const { saving, error, send } = useValueSend(onStale);
    async function approve() {
        const done = await send(`${path}/approve`, { expectedVersion: record.version, contentHash: record.contentHash });
        if (done) onDone();
    }
    return (
        <ValueFormModal id={id} title={title} description={description} confirmLabel={t('erp.stockValue.approve')} saving={saving} error={error} onClose={onClose} onConfirm={() => void approve()}>
            {children}
        </ValueFormModal>
    );
}
