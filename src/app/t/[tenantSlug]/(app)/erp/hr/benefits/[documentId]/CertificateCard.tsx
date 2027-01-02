'use client';

/**
 * One certificate: where it stands, who prepared and approved it, and its
 * filing. What it says opens only for the person the mandate names.
 */
import { useState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { benefitPath, certificateVariant, certificateWord, ownMandateOf, signersOf } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitCertificateView, CertificateSummary, NoiMandateView } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantApiUrl } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { useHrT } from '../../use-hr-ui';
import { AttemptsPanel } from '../_filing/AttemptsPanel';
import { CertificateContentSheet } from './CertificateContentSheet';
import { CertificateFilePanel } from './CertificateFilePanel';
import { ApproveCertificateModal, DiscardCertificateModal, SubmitCertificateModal } from './CertificateStepModals';
import type { BenefitViewer } from './DocumentClient';

type Act = 'submit' | 'approve' | 'discard' | 'content';

interface Props {
    summary: CertificateSummary;
    viewer: BenefitViewer;
    /** Null until they are read. */
    mandates: readonly NoiMandateView[] | null;
    mandatesFailed: boolean;
    onChanged: () => void;
    /** It certifies a change after another certificate. */
    ofChange?: boolean;
}

export function CertificateCard({ summary, ofChange = false, viewer, mandates, mandatesFailed, onChanged }: Props) {
    const t = useHrT();
    const { data: certificate, error, mutate } = useTenantSWR<BenefitCertificateView>(benefitPath.certificate(summary.id));
    const [act, setAct] = useState<Act | null>(null);
    const changed = () => {
        setAct(null);
        void mutate();
        onChanged();
    };
    const c = certificate ?? summary;
    const step = certificate && { certificate, onClose: () => setAct(null), onReread: () => { void mutate(); onChanged(); }, onDone: changed };
    return (
        <article className="space-y-default py-4 first:pt-0 last:pb-0" data-certificate={c.sequence} aria-labelledby={`erp-benefit-certificate-${c.sequence}`}>
            <div className="flex flex-wrap items-center gap-tight">
                <Heading level={3} id={`erp-benefit-certificate-${c.sequence}`}>
                    {t('erp.benefits.certificates.name', { number: c.sequence, record: t(ofChange ? 'erp.benefits.record.ofChange' : `erp.benefits.record.code.${c.recordCode}`) })}
                </Heading>
                <StatusBadge variant={certificateVariant(c)} size="sm">
                    {t(`erp.benefits.certificates.word.${certificateWord(c)}`)}
                </StatusBadge>
            </div>
            {!certificate && (
                <p className="text-sm text-content-muted" role="status">
                    {t(error ? 'erp.hr.common.loadFailed' : 'erp.hr.common.loading')}
                </p>
            )}
            {certificate && (
                <>
                    <Standing certificate={certificate} mayManage={viewer.manage} />
                    <CertificateFacts certificate={certificate} />
                    <Steps certificate={certificate} onAct={setAct} />
                    <Reading certificate={certificate} mandates={mandates} mandatesFailed={mandatesFailed} onOpen={() => setAct('content')} />
                    {certificate.status === 'APPROVED' && certificate.can.readContent && <CertificateFilePanel certificate={certificate} />}
                    {certificate.status === 'APPROVED' && viewer.manage && (
                        <AttemptsPanel certificate={certificate} ownMandate={mandates ? ownMandateOf(mandates, viewer.userId) : null} onChanged={changed} />
                    )}
                </>
            )}
            {step && act === 'submit' && <SubmitCertificateModal {...step} />}
            {step && act === 'approve' && <ApproveCertificateModal {...step} />}
            {step && act === 'discard' && <DiscardCertificateModal {...step} />}
            {certificate && act === 'content' && <CertificateContentSheet certificateId={certificate.id} sequence={certificate.sequence} onClose={() => setAct(null)} />}
        </article>
    );
}

/** What waits, and for whom. */
function Standing({ certificate: c, mayManage }: { certificate: BenefitCertificateView; mayManage: boolean }) {
    const t = useHrT();
    if (c.result === 'RETURNED') {
        return (
            <InlineNotice variant="warning" id={`erp-benefit-returned-${c.sequence}`} title={t('erp.benefits.certificates.returnedTitle')}>
                {c.resultCodes.length > 0 && t('erp.benefits.certificates.returnedCodes', { codes: c.resultCodes.join(', ') })}{' '}
                {c.refileDueOn && t('erp.benefits.certificates.refileBy', { date: formatDate(c.refileDueOn) })}
            </InlineNotice>
        );
    }
    if (c.result === 'ACCEPTED') return <p className="text-sm text-content-muted">{t('erp.benefits.certificates.acceptedSays')}</p>;
    if (c.status === 'PENDING_APPROVAL' && !c.can.approve) return <p className="text-sm text-content-muted" data-waits="approval">{t(mayManage ? 'erp.benefits.approve.somebodyElse' : 'erp.benefits.approve.waits')}</p>;
    if (c.status === 'DISCARDED' && c.discardCode) return <p className="text-sm text-content-muted">{t(`erp.benefits.discard.code.${c.discardCode}`)}</p>;
    return null;
}

function CertificateFacts({ certificate: c }: { certificate: BenefitCertificateView }) {
    const t = useHrT();
    const unknown = t('erp.hr.common.nameUnknown');
    return (
        <>
            <Facts
                items={[
                    { label: t('erp.benefits.certificates.preparedBy'), value: t('erp.benefits.by', { name: c.preparedByName ?? unknown, date: formatDate(c.createdAt) }) },
                    ...(c.submittedByName ? [{ label: t('erp.benefits.certificates.submittedBy'), value: c.submittedByName }] : []),
                    ...(c.decidedByName ? [{ label: t(c.status === 'DISCARDED' ? 'erp.benefits.certificates.discardedBy' : 'erp.benefits.certificates.approvedBy'), value: c.decidedByName }] : []),
                    { label: t('erp.benefits.certificates.dueOn'), value: formatDate(c.dueOn) },
                    ...(c.acceptedReference ? [{ label: t('erp.benefits.certificates.acceptedReference'), value: c.acceptedReference }] : []),
                ]}
            />
            {c.warnings.length > 0 && (
                <div className="space-y-tight text-sm">
                    <p className="font-medium text-content-default">{t('erp.benefits.warnings.title')}</p>
                    <ul className="list-disc space-y-tight pl-5 text-content-muted">
                        {c.warnings.map((w) => (
                            <li key={w}>{t(`erp.benefits.warning.${w}`)}</li>
                        ))}
                    </ul>
                </div>
            )}
        </>
    );
}

function Steps({ certificate: c, onAct }: { certificate: BenefitCertificateView; onAct: (act: Act) => void }): ReactNode {
    const t = useHrT();
    if (!c.can.submit && !c.can.approve && !c.can.discard) return null;
    return (
        <div className="flex flex-wrap gap-tight">
            {(['submit', 'approve'] as const).map(
                (act) =>
                    c.can[act] && (
                        <Button key={act} variant="secondary" size="sm" onClick={() => onAct(act)} id={`erp-benefit-certificate-${act}`}>
                            {t(`erp.benefits.${act}.open`)}
                        </Button>
                    ),
            )}
            {c.can.discard && (
                <Button variant="ghost" size="sm" onClick={() => onAct('discard')} id="erp-benefit-certificate-discard">
                    {t('erp.benefits.discard.open')}
                </Button>
            )}
        </div>
    );
}

function Reading({ certificate: c, mandates, mandatesFailed, onOpen }: { certificate: BenefitCertificateView; mandates: readonly NoiMandateView[] | null; mandatesFailed: boolean; onOpen: () => void }) {
    const t = useHrT();
    const apiUrl = useTenantApiUrl();
    if (c.can.readContent) {
        return (
            <div className="space-y-tight">
                <div className="flex flex-wrap gap-tight">
                    <Button variant="secondary" size="sm" onClick={onOpen} id="erp-benefit-certificate-read">
                        {t('erp.benefits.content.open')}
                    </Button>
                    {c.status === 'APPROVED' && (
                        <a href={apiUrl(benefitPath.certificateStep(c.id, 'control-sheet'))} download className={buttonVariants({ variant: 'secondary', size: 'sm' })} id="erp-benefit-control-sheet">
                            {t('erp.benefits.content.sheet')}
                        </a>
                    )}
                </div>
                {c.status === 'APPROVED' && <p className="text-xs text-content-muted">{t('erp.benefits.content.sheetHint')}</p>}
            </div>
        );
    }
    if (mandates === null) return mandatesFailed ? <p className="text-sm text-content-muted">{t('erp.benefits.content.signerOnly')}</p> : null;
    const signers = signersOf(mandates);
    return (
        <p className="text-sm text-content-muted" id={`erp-benefit-signer-only-${c.sequence}`}>
            {signers.length === 0 ? t('erp.benefits.content.signerMissing') : t('erp.benefits.content.onlySigner', { names: signers.join(', '), count: signers.length })}
        </p>
    );
}
