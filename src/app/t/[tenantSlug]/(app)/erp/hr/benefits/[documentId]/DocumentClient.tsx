'use client';

/**
 * One sick note or benefit application (Inflect Business P24.2): what it says,
 * what is still missing before НОИ can be told, and the certificates about it.
 */
import { useState } from 'react';
import { OverflowAction, PrimaryAction } from '@/components/layout/PageActions';
import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { Button } from '@/components/ui/button';
import { InlineNotice } from '@/components/ui/inline-notice';
import { MetaStrip } from '@/components/ui/meta-strip';
import { Plus } from 'lucide-react';
import { ApiClientError } from '@/lib/api-client';
import { BENEFITS_PATH, benefitPath, DOCUMENT_STATE_VARIANT, nextDeadlineOf } from '@/lib/erp/benefits/benefits-ui';
import type { BenefitDocumentDetail } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate } from '@inflect/ui/lib/format-date';
import { DeadlineCell } from '../../DeadlineCell';
import { useHrT } from '../../use-hr-ui';
import { DocumentModal } from '../DocumentModal';
import { BenefitDetailsModal } from './BenefitDetailsModal';
import { CertificatesSection } from './CertificatesSection';
import { ChangesSection } from './ChangesSection';
import { DocumentFacts } from './DocumentFacts';
import { HoldModal, ReleaseModal, WithdrawDocumentModal } from './DocumentStepModals';
import { MissingPoints } from './MissingPoints';
import { PrepareCertificateModal } from './PrepareCertificateModal';

export interface BenefitViewer {
    readonly userId: string;
    readonly manage: boolean;
    readonly bank: boolean;
}

export type DocumentAct = 'change' | 'hold' | 'release' | 'withdraw' | 'prepare' | 'details';

export function DocumentClient({ documentId, viewer, today }: { documentId: string; viewer: BenefitViewer; today: string }) {
    const t = useHrT();
    const tenantHref = useTenantHref();
    const [act, setAct] = useState<DocumentAct | null>(null);
    const { data: doc, error, isLoading, mutate } = useTenantSWR<BenefitDocumentDetail>(benefitPath.document(documentId));
    const reread = () => void mutate();
    const close = () => setAct(null);
    const missing = error instanceof ApiClientError && error.status === 404;
    const title = doc ? `${t(`erp.benefits.kind.${doc.documentKind}`)}, ${doc.person.name || t('erp.hr.common.nameUnknown')}` : t('erp.benefits.oneTitle');
    const deadline = doc ? nextDeadlineOf(doc, today) : null;
    const step = doc && { document: doc, onClose: close, onReread: reread, onDone: () => { close(); reread(); } };

    return (
        <EntityDetailLayout
            back={{ smart: true }}
            breadcrumbs={[{ label: t('erp.benefits.title'), href: tenantHref(BENEFITS_PATH) }, { label: title }]}
            title={title}
            meta={
                doc && (
                    <MetaStrip
                        items={[
                            { kind: 'status', label: t('erp.benefits.col.state'), value: t(`erp.benefits.state.${doc.state}`), variant: DOCUMENT_STATE_VARIANT[doc.state] },
                            { label: t('erp.benefits.field.employmentNumber'), value: doc.person.employmentNumber },
                            { label: t('erp.benefits.col.presentedOn'), value: formatDate(doc.presentedOn) },
                            ...(deadline === null
                                ? []
                                : [{ label: t(deadline.ofChange ? 'erp.benefits.col.changeBy' : 'erp.benefits.col.fileBy'), value: <DeadlineCell dueOn={deadline.on} state={deadline.state} /> }]),
                        ]}
                    />
                )
            }
            actions={doc && offersAct(doc) ? <Actions doc={doc} onAct={setAct} /> : undefined}
            loading={isLoading && !doc}
            error={error && !doc && !missing ? { message: t('erp.hr.common.loadFailed'), onRetry: reread } : null}
            empty={missing && !doc ? { message: t('erp.benefits.notFound') } : null}
        >
            {doc && (
                <div className="space-y-section">
                    <StandingNotices doc={doc} mayManage={viewer.manage} deadlineRuns={deadline !== null && !deadline.ofChange} />
                    <MissingPoints doc={doc} mayManage={viewer.manage} onAct={setAct} />
                    <CertificatesSection doc={doc} viewer={viewer} onChanged={reread} />
                    <ChangesSection doc={doc} viewer={viewer} today={today} onChanged={reread} />
                    <DocumentFacts doc={doc} onOpenDetails={() => setAct('details')} />
                </div>
            )}
            {doc && act === 'change' && <DocumentModal document={doc} today={today} onClose={close} onReread={reread} onDone={reread} />}
            {step && act === 'hold' && <HoldModal {...step} />}
            {step && act === 'release' && <ReleaseModal {...step} />}
            {step && act === 'withdraw' && <WithdrawDocumentModal {...step} />}
            {step && act === 'prepare' && <PrepareCertificateModal {...step} today={today} />}
            {doc && act === 'details' && <BenefitDetailsModal person={doc.person} mayReadBank={viewer.bank} onClose={close} onSaved={reread} />}
        </EntityDetailLayout>
    );
}

/** Without one, the header has no action row: a phone would show an empty band there. */
const offersAct = ({ can }: BenefitDocumentDetail): boolean => can.change || can.hold || can.release || can.withdraw || can.prepare || can.restate;

function Actions({ doc, onAct }: { doc: BenefitDocumentDetail; onAct: (act: DocumentAct) => void }) {
    const t = useHrT();
    const secondary = [
        ...(doc.can.change ? (['change'] as const) : []),
        ...(doc.can.hold ? (['hold'] as const) : []),
        ...(doc.can.release ? (['release'] as const) : []),
    ];
    return (
        <>
            {secondary.map((act) => (
                <OverflowAction key={act} label={t(`erp.benefits.${act}.open`)} onSelect={() => onAct(act)}>
                    <Button variant="secondary" size="sm" onClick={() => onAct(act)} id={`erp-benefit-open-${act}`}>
                        {t(`erp.benefits.${act}.open`)}
                    </Button>
                </OverflowAction>
            ))}
            {doc.can.restate && (
                <OverflowAction label={t('erp.benefits.prepare.restateOpen')} onSelect={() => onAct('prepare')}>
                    <Button variant="secondary" size="sm" onClick={() => onAct('prepare')} id="erp-benefit-open-restate">
                        {t('erp.benefits.prepare.restateOpen')}
                    </Button>
                </OverflowAction>
            )}
            {doc.can.withdraw && (
                <Button variant="destructive" size="sm" onClick={() => onAct('withdraw')} id="erp-benefit-open-withdraw">
                    {t('erp.benefits.withdraw.open')}
                </Button>
            )}
            {doc.can.prepare && (
                <PrimaryAction>
                    <Button variant="primary" size="sm" icon={<Plus />} onClick={() => onAct('prepare')} id="erp-benefit-open-prepare">
                        {t('erp.benefits.prepare.open')}
                    </Button>
                </PrimaryAction>
            )}
        </>
    );
}

/** What stands over the whole document: held for an appeal, withdrawn, or what НОИ has to hear next. */
function StandingNotices({ doc, mayManage, deadlineRuns }: { doc: BenefitDocumentDetail; mayManage: boolean; deadlineRuns: boolean }) {
    const t = useHrT();
    const held = doc.hold && doc.hold.releasedAt === null ? doc.hold : null;
    return (
        <>
            {held && (
                <InlineNotice variant="warning" id="erp-benefit-held" title={t('erp.benefits.hold.standingTitle')}>
                    {t('erp.benefits.hold.standing', { reference: held.reference, date: formatDate(held.heldAt) })}
                </InlineNotice>
            )}
            {doc.withdrawalCode && (
                <InlineNotice variant="info" id="erp-benefit-withdrawn" title={t('erp.benefits.withdraw.standingTitle')}>
                    {t(`erp.benefits.withdraw.code.${doc.withdrawalCode}`)}
                </InlineNotice>
            )}
            <InlineNotice variant="info" id="erp-benefit-next" title={t(`erp.benefits.next.title.${doc.next.code ?? 'NOTHING'}`)}>
                {t(`erp.benefits.next.why.${doc.next.why}`)}
                {deadlineRuns && doc.dueOn !== doc.fileBy && ` ${t('erp.benefits.legalDayWhole', { date: formatDate(doc.dueOn), fileBy: formatDate(doc.fileBy) })}`}
            </InlineNotice>
            {!mayManage && <p className="text-sm text-content-muted">{t('erp.benefits.readOnly')}</p>}
        </>
    );
}
