'use client';

/** Void a protocol: its number stays used and the paper stays on record; a new one may follow. */
import { useState } from 'react';
import { PROTOCOL_VOID_CODES, protocolPath, type ProtocolWire } from '@/lib/erp/bills-ui';
import { ActModal } from '../../_shared/ActModal';
import { SelectField } from '../../_shared/SelectField';
import { useDocAct } from '../../_shared/use-doc-act';
import { useErpT } from '../../_shared/use-erp-ui';
import { PROTOCOL_REFUSALS } from '../refusals';

export function VoidProtocolModal({ protocol, onClose, onDone, onStale }: { protocol: ProtocolWire; onClose: () => void; onDone: () => void; onStale: () => void }) {
    const t = useErpT();
    const act = useDocAct('protocol-void', PROTOCOL_REFUSALS, { onStale });
    const [code, setCode] = useState('');
    return (
        <ActModal
            id="erp-protocol-void-form"
            title={t('erp.bills.protocol.voidTitle', { number: protocol.documentNumber })}
            description={t('erp.bills.protocol.voidDescription')}
            confirm={t('erp.bills.protocol.voidConfirm')}
            danger
            act={act}
            disabled={!code}
            onConfirm={() => {
                void act.send(`${protocolPath(protocol.id)}/void`, { expectedVersion: protocol.version, voidCode: code }).then((ok) => ok && onDone());
            }}
            onClose={onClose}
        >
            <SelectField
                id="erp-protocol-void-code"
                label={t('erp.bills.protocol.voidReason')}
                options={PROTOCOL_VOID_CODES.map((c) => ({ value: c, label: t(`erp.bills.protocol.voidCode.${c}`) }))}
                value={code}
                onChange={setCode}
                placeholder={t('erp.bills.reject.choose')}
                required
            />
        </ActModal>
    );
}
