'use client';

/** Hand a certificate over for approval, approve it as somebody else, or put it aside. */
import { useState } from 'react';
import { InlineNotice } from '@/components/ui/inline-notice';
import { benefitPath } from '@/lib/erp/benefits/benefits-ui';
import { CERTIFICATE_DISCARD_CODES } from '@/lib/erp/benefits/contract';
import type { BenefitCertificateView } from '@/lib/erp/benefits/wire';
import { HrDialog } from '../../HrDialog';
import { Acknowledge } from '../../payroll/[runId]/Acknowledge';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { Choice } from '../fields';

interface StepProps {
    certificate: BenefitCertificateView;
    onClose: () => void;
    onReread: () => void;
    onDone: () => void;
}

export function SubmitCertificateModal({ certificate: c, ...dialog }: StepProps) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            {...dialog}
            id="benefit-submit"
            title={t('erp.benefits.submit.title')}
            description={t('erp.benefits.submit.description')}
            submitLabel={t('erp.benefits.submit.submit')}
            blocked={!c.can.submit}
            version={c.version}
            send={(expectedVersion) => send(benefitPath.certificateStep(c.id, 'submit'), { expectedVersion })}
        />
    );
}

export function ApproveCertificateModal({ certificate: c, ...dialog }: StepProps) {
    const t = useHrT();
    const send = useHrSend();
    const [accepted, setAccepted] = useState<readonly string[]>([]);
    return (
        <HrDialog
            {...dialog}
            id="benefit-approve"
            title={t('erp.benefits.approve.title')}
            description={t('erp.benefits.approve.description', { name: c.person.name || t('erp.hr.common.nameUnknown') })}
            submitLabel={t('erp.benefits.approve.submit')}
            blocked={!c.can.approve}
            version={c.version}
            send={(expectedVersion) => {
                if (c.warnings.some((w) => !accepted.includes(w))) return t('erp.benefits.need.warnings');
                return send(benefitPath.certificateStep(c.id, 'approve'), { expectedVersion, contentHash: c.contentHash, acceptedWarnings: c.warnings });
            }}
        >
            <InlineNotice variant="info" id="benefit-approve-check">
                {t(c.can.readContent ? 'erp.benefits.approve.readFirst' : 'erp.benefits.approve.notSigner')}
            </InlineNotice>
            {c.warnings.map((w) => (
                <Acknowledge
                    key={w}
                    id={`benefit-approve-${w}`}
                    checked={accepted.includes(w)}
                    onChange={(on) => setAccepted((list) => (on ? [...list, w] : list.filter((x) => x !== w)))}
                    label={t('erp.benefits.approve.accept', { warning: t(`erp.benefits.warning.${w}`) })}
                />
            ))}
        </HrDialog>
    );
}

export function DiscardCertificateModal({ certificate: c, ...dialog }: StepProps) {
    const t = useHrT();
    const send = useHrSend();
    const [code, setCode] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="benefit-discard"
            title={t('erp.benefits.discard.title')}
            description={t('erp.benefits.discard.description')}
            submitLabel={t('erp.benefits.discard.submit')}
            destructive
            blocked={!c.can.discard}
            version={c.version}
            send={(expectedVersion) => (code === '' ? t('erp.benefits.need.discardCode') : send(benefitPath.certificateStep(c.id, 'discard'), { expectedVersion, code }))}
        >
            <Choice
                id="benefit-discard-code"
                label={t('erp.benefits.discard.codeLabel')}
                required
                options={CERTIFICATE_DISCARD_CODES.map((x) => ({ value: x, label: t(`erp.benefits.discard.code.${x}`) }))}
                value={code}
                onChange={setCode}
                placeholder={t('erp.benefits.choose')}
            />
        </HrDialog>
    );
}
