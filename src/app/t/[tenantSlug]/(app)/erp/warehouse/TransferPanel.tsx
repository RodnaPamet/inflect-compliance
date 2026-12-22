'use client';

/**
 * Sending goods to another warehouse (Inflect Business P25.2c). They leave
 * this one at once and are in neither until the other takes them in.
 */
import { useMemo, useState } from 'react';
import type { WarehouseChoice } from '../_shared/stock-types';
import { SelectField } from '../_shared/SelectField';
import { useErpT } from '../_shared/use-erp-ui';
import { workBodyLines, type WorkEntry } from '@/lib/erp/warehouse-work-ui';
import { useWorkSession } from './use-work-session';
import { useWorkSubmit } from './use-work-submit';
import { WorkBench } from './WorkBench';
import type { WorkAnswer, WorkPanelProps } from './work-types';

const NO_NAMES: ReadonlyMap<string, never> = new Map<string, never>();
type TransferAnswer = WorkAnswer & { transfer: { transferNumber: number } };

export function TransferPanel({ warehouses, warehouseId, bins, disabled, onDone, onDirty, onStartOver }: WorkPanelProps & { warehouses: readonly WarehouseChoice[] }) {
    const t = useErpT();
    const [to, setTo] = useState('');
    const session = useWorkSession({ mode: 'TRANSFER', lines: null, bins, onDirty });
    const submit = useWorkSubmit('erp-transfer', () => undefined);
    const targets = useMemo(
        () => warehouses.filter((w) => w.id !== warehouseId && w.status === 'ACTIVE' && w.writer === 'ERP').map((w) => ({ value: w.id, label: `${w.warehouseCode} · ${w.warehouseLabel}` })),
        [warehouses, warehouseId],
    );
    const finish = (answer: TransferAnswer | null) => {
        if (answer) onDone({ kind: 'transferred', movementId: answer.movement.id, movementNumber: answer.movement.movementNumber, transferNumber: answer.transfer.transferNumber });
    };
    const send = async (entries: readonly WorkEntry[], documentRef: string | null) => {
        if (!to) {
            submit.setError(t('erp.warehouseWork.pickDestination'));
            return;
        }
        finish(await submit.send<TransferAnswer>('/erp/inventory/transfers', {
            fromWarehouseId: warehouseId, toWarehouseId: to, lines: workBodyLines(entries, 'TRANSFER'), ...(documentRef ? { documentRef } : {}),
        }));
    };
    return (
        <WorkBench
            id="erp-transfer"
            mode="TRANSFER"
            warehouseId={warehouseId}
            bins={bins}
            session={session}
            submit={submit}
            lines={null}
            names={NO_NAMES}
            submitLabel={t('erp.warehouseWork.sendTransfer')}
            referenceLabel={t('erp.warehouseWork.transferReference')}
            disabled={disabled}
            before={
                <>
                    <SelectField id="erp-transfer-to" label={t('erp.warehouseWork.destination')} hint={t('erp.warehouseWork.destinationHint')} options={targets} value={to} onChange={setTo} search required disabled={submit.sending || submit.unanswered} />
                    {targets.length === 0 && <p className="text-sm text-content-muted">{t('erp.warehouseWork.destinationMissing')}</p>}
                </>
            }
            onSubmit={(entries, documentRef) => void send(entries, documentRef)}
            onResend={async () => finish(await submit.resend<TransferAnswer>())}
            onStartOver={onStartOver}
        />
    );
}
