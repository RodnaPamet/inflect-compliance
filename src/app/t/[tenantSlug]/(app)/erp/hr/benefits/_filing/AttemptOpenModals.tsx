'use client';

/** Open a filing under one's own mandate, and say that it was handed to НОИ's portal. */
import { useState } from 'react';
import type { AttemptView } from '@/app-layer/usecases/erp/hr/declarations/attempt-support';
import { benefitPath, isSha256 } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitCertificateView } from '@/lib/erp/benefits/wire';
import { HrDialog } from '../../HrDialog';
import { useCommandId, useHrSend, useHrT } from '../../use-hr-ui';
import { EvidenceField } from './EvidenceField';

export interface FilingDialogProps {
    onClose: () => void;
    onReread: () => void;
    onDone: () => void;
}

export function PrepareAttemptModal({ certificate: c, mandateId, ...dialog }: FilingDialogProps & { certificate: BenefitCertificateView; mandateId: string }) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    return (
        <HrDialog
            {...dialog}
            id="benefit-filing-prepare"
            title={t('erp.benefits.filing.prepare.title')}
            description={t('erp.benefits.filing.prepare.description')}
            submitLabel={t('erp.benefits.filing.prepare.submit')}
            version={null}
            send={() => send(benefitPath.certificateStep(c.id, 'attempts'), { mandateId, commandId: commandFor({ mandateId }) })}
        />
    );
}

export function HandOffModal({ attempt: a, dispatchActive, ...dialog }: FilingDialogProps & { attempt: AttemptView; dispatchActive: boolean }) {
    const t = useHrT();
    const send = useHrSend();
    const commandFor = useCommandId();
    const [signed, setSigned] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="benefit-filing-handoff"
            title={t('erp.benefits.filing.handoff.title')}
            description={t('erp.benefits.filing.handoff.description')}
            submitLabel={t('erp.benefits.filing.handoff.submit')}
            blocked={a.status !== 'READY' || !dispatchActive}
            version={a.version}
            send={(expectedVersion) => {
                if (signed.trim() !== '' && !isSha256(signed)) return t('erp.benefits.need.checksum');
                const attempts = [{ attemptId: a.id, expectedVersion, ...(signed.trim() ? { signedSha256: signed.trim().toLowerCase() } : {}) }];
                return send(benefitPath.handoff, { attempts, commandId: commandFor(attempts) });
            }}
        >
            <EvidenceField id="benefit-filing-signed" label={t('erp.benefits.filing.handoff.signed')} hint={t('erp.benefits.filing.handoff.signedHint')} value={signed} onChange={setSigned} />
        </HrDialog>
    );
}
