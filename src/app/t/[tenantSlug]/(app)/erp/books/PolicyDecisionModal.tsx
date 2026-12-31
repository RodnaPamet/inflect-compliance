'use client';

/**
 * A second person's answer to new settings (Inflect Business): approve exactly
 * what is on screen, or send them back with a reason. The request names the
 * content that was read, so other content is never approved by accident.
 */
import { useState } from 'react';
import { formatDate } from '@inflect/ui/lib/format-date';
import { POLICY_REJECTION_CODES, type SetupPolicy } from '@/lib/erp/setup-ui';
import { ActModal } from '../_shared/ActModal';
import { Facts } from '../_shared/RecordSheet';
import { useDocAct } from '../_shared/use-doc-act';
import { useErpT } from '../_shared/use-erp-ui';
import { PickField } from './fields';
import { policyFacts } from './policy-facts';

const REFUSALS = {
    ERP_POLICY_HASH_MISMATCH: 'erp.setup.refusal.ERP_POLICY_HASH_MISMATCH',
    ERP_POLICY_DECIDED: 'erp.setup.refusal.ERP_POLICY_DECIDED',
    ERP_POLICY_SELF_DECISION: 'erp.setup.refusal.ERP_POLICY_SELF_DECISION',
    ERP_POLICY_IN_CLOSED_PERIOD: 'erp.setup.refusal.ERP_POLICY_IN_CLOSED_PERIOD',
    ERP_POLICY_EFFECTIVE_TAKEN: 'erp.setup.refusal.ERP_POLICY_EFFECTIVE_TAKEN',
} as const;

export function PolicyDecisionModal({ policy, decision, onClose, onDone }: {
    policy: SetupPolicy;
    decision: 'APPROVE' | 'REJECT';
    onClose: () => void;
    onDone: (message: string) => void;
}) {
    const t = useErpT();
    const [code, setCode] = useState<string>('WRONG_SERIES');
    const act = useDocAct('erp-policy-decision', REFUSALS);
    const reject = decision === 'REJECT';
    const words = reject ? 'reject' : 'approve';

    async function save() {
        const body = { decision, contentHash: policy.contentHash, ...(reject ? { rejectionCode: code } : {}) };
        if (await act.send(`/erp/policies/${policy.id}/decision`, body)) onDone(t(`erp.setup.policy.${words}Done`));
    }

    return (
        <ActModal
            id="erp-setup-policy-decision"
            title={t(`erp.setup.policy.${words}Title`)}
            description={t(`erp.setup.policy.${words}Description`)}
            confirm={t(`erp.setup.policy.${words}`)}
            danger={reject}
            act={act}
            onConfirm={() => void save()}
            onClose={onClose}
        >
            <Facts id="erp-setup-policy-decision-facts" rows={policyFacts(t, policy, formatDate)} />
            {reject && (
                <PickField
                    id="erp-setup-policy-code"
                    label={t('erp.setup.policy.rejectReason')}
                    options={POLICY_REJECTION_CODES.map((value) => ({ value, label: t(`erp.setup.rejection.${value}`) }))}
                    value={code}
                    onChange={setCode}
                />
            )}
        </ActModal>
    );
}
