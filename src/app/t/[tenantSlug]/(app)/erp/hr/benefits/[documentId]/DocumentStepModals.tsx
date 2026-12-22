'use client';

/** Hold a document while it is appealed, take the hold off, or withdraw it. */
import { useState } from 'react';
import { benefitPath } from '@/lib/erp/benefits/benefits-ui';
import { WITHDRAWAL_CODES } from '@/lib/erp/benefits/contract';
import type { BenefitDocumentDetail } from '@/lib/erp/benefits/wire';
import { HrDialog } from '../../HrDialog';
import { useHrSend, useHrT } from '../../use-hr-ui';
import { Choice, TextField } from '../fields';

export interface DocumentStepProps {
    document: BenefitDocumentDetail;
    onClose: () => void;
    onReread: () => void;
    onDone: () => void;
}

export function HoldModal({ document: doc, ...dialog }: DocumentStepProps) {
    const t = useHrT();
    const send = useHrSend();
    const [reference, setReference] = useState('');
    return (
        <HrDialog
            {...dialog}
            id="benefit-hold"
            title={t('erp.benefits.hold.title')}
            description={t('erp.benefits.hold.description')}
            submitLabel={t('erp.benefits.hold.submit')}
            blocked={!doc.can.hold}
            version={doc.version}
            send={(expectedVersion) =>
                reference.trim().length < 3 ? t('erp.benefits.need.holdReference') : send(benefitPath.documentStep(doc.id, 'hold'), { expectedVersion, reference: reference.trim() })
            }
        >
            <TextField id="benefit-hold-reference" label={t('erp.benefits.hold.reference')} required value={reference} onChange={setReference} description={t('erp.benefits.hold.referenceHint')} />
        </HrDialog>
    );
}

export function ReleaseModal({ document: doc, ...dialog }: DocumentStepProps) {
    const t = useHrT();
    const send = useHrSend();
    return (
        <HrDialog
            {...dialog}
            id="benefit-release"
            title={t('erp.benefits.release.title')}
            description={t('erp.benefits.release.description')}
            submitLabel={t('erp.benefits.release.submit')}
            blocked={!doc.can.release}
            version={doc.version}
            send={(expectedVersion) => send(benefitPath.documentStep(doc.id, 'release'), { expectedVersion })}
        />
    );
}

export function WithdrawDocumentModal({ document: doc, ...dialog }: DocumentStepProps) {
    const t = useHrT();
    const send = useHrSend();
    const [code, setCode] = useState('');
    const filed = doc.certificates.some((c) => c.result === 'ACCEPTED');
    return (
        <HrDialog
            {...dialog}
            id="benefit-withdraw"
            title={t('erp.benefits.withdraw.title')}
            description={t(filed ? 'erp.benefits.withdraw.descriptionFiled' : 'erp.benefits.withdraw.description')}
            submitLabel={t('erp.benefits.withdraw.submit')}
            destructive
            blocked={!doc.can.withdraw}
            version={doc.version}
            send={(expectedVersion) => (code === '' ? t('erp.benefits.need.withdrawCode') : send(benefitPath.documentStep(doc.id, 'withdrawal'), { expectedVersion, code }))}
        >
            <Choice
                id="benefit-withdraw-code"
                label={t('erp.benefits.withdraw.codeLabel')}
                required
                options={WITHDRAWAL_CODES.map((c) => ({ value: c, label: t(`erp.benefits.withdraw.code.${c}`) }))}
                value={code}
                onChange={setCode}
                placeholder={t('erp.benefits.choose')}
            />
        </HrDialog>
    );
}
