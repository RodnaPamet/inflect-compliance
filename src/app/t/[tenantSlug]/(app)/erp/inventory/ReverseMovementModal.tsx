'use client';

/** Prepare the correction that takes a movement back exactly (Inflect Business P25.2c). */
import { useState } from 'react';
import { FormField } from '@/components/ui/form-field';
import { Input } from '@/components/ui/input';
import { ActModal } from '../_shared/ActModal';
import type { MovementDetail } from '../_shared/stock-types';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export function ReverseMovementModal({ movement, onClose, onDone, onStale }: {
    movement: MovementDetail;
    onClose: () => void;
    onDone: (correctionId: string) => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('stock-reversal', onStale);
    const [supportRef, setSupportRef] = useState('');
    async function prepare() {
        const answer = await act.send<{ correction: { id: string } }>(`/erp/inventory/movements/${movement.id}/reversal`, {
            commandId: act.commandId, ...(supportRef.trim() ? { supportRef: supportRef.trim() } : {}),
        });
        if (answer) onDone(answer.correction.id);
    }
    return (
        <ActModal
            id="erp-inventory-reversal"
            title={t('erp.inventory.reverseTitle', { number: movement.movementNumber })}
            description={t('erp.inventory.reverseDesc')}
            confirm={t('erp.inventory.reverseConfirm')}
            act={act}
            onConfirm={() => void prepare()}
            onClose={onClose}
        >
            <FormField label={t('erp.inventory.supportRef')} description={t('erp.inventory.supportRefHint')}>
                <Input id="erp-inventory-reversal-ref" value={supportRef} onChange={(e) => setSupportRef(e.target.value)} maxLength={100} autoComplete="off" />
            </FormField>
        </ActModal>
    );
}
