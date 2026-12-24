'use client';

/**
 * Approve or reject what somebody else prepared (Inflect Business P25.2c).
 * The answer names the hash of what is on screen, so a decision never lands
 * on something the person did not read. `rest` carries what an approval
 * must also state (an opening's outstanding lines).
 */
import type { ReactNode } from 'react';
import { ActModal } from '../_shared/ActModal';
import { useErpAct, useErpT } from '../_shared/use-erp-ui';

export type Decision = 'APPROVE' | 'REJECT';

export function DecisionModal({ kind, path, decision, contentHash, rest, disabled = false, children, onClose, onDone, onStale }: {
    kind: 'activation' | 'correction';
    path: string;
    decision: Decision;
    contentHash: string;
    rest?: Readonly<Record<string, unknown>>;
    disabled?: boolean;
    children?: ReactNode;
    onClose: () => void;
    onDone: () => void;
    onStale: () => void;
}) {
    const t = useErpT();
    const act = useErpAct('stock-decision', onStale);
    async function decide() {
        if (await act.send(path, { decision, contentHash, ...rest })) onDone();
    }
    return (
        <ActModal
            id={`erp-inventory-${kind}-decision`}
            title={t(`erp.inventory.decision.${kind}.${decision}.title`)}
            description={t(`erp.inventory.decision.${kind}.${decision}.desc`)}
            confirm={t(`erp.inventory.decision.${kind}.${decision}.confirm`)}
            act={act}
            disabled={disabled}
            onConfirm={() => void decide()}
            onClose={onClose}
        >
            {children}
        </ActModal>
    );
}
