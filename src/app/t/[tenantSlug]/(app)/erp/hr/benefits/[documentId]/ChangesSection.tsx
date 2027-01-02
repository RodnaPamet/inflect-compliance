'use client';

/**
 * What changed after НОИ accepted the certificate (Inflect Business P32.1):
 * each change is certified on its own within three working days.
 */
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { cardVariants } from '@/components/ui/card';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { benefitPath, CHANGE_STATE_VARIANT } from '@/lib/erp/benefits/benefits-ui';
import { CHANGE_WORDS } from '@/lib/erp/benefits/noi-words';
import type { BenefitChangeView, BenefitDocumentDetail, NoiMandateView } from '@/lib/erp/benefits/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import { cn } from '@inflect/ui/lib/cn';
import { formatDate } from '@inflect/ui/lib/format-date';
import { Facts } from '../../Facts';
import { useHrT } from '../../use-hr-ui';
import { useNoiWords } from '../use-noi-words';
import { CertificateCard } from './CertificateCard';
import { PrepareChangeModal, RecordChangeModal, WithdrawChangeModal } from './ChangeModals';
import type { BenefitViewer } from './DocumentClient';

type Act = { readonly kind: 'record' } | { readonly kind: 'prepare' | 'withdraw'; readonly change: BenefitChangeView };

export function ChangesSection({ doc, viewer, today, onChanged }: { doc: BenefitDocumentDetail; viewer: BenefitViewer; today: string; onChanged: () => void }) {
    const t = useHrT();
    const words = useNoiWords();
    const [act, setAct] = useState<Act | null>(null);
    const mandates = useTenantSWR<{ rows: readonly NoiMandateView[] }>(doc.changes.some((c) => c.certificate) ? benefitPath.mandates(doc.bookId) : null);
    if (doc.changes.length === 0 && doc.toReport.length === 0 && !doc.can.recordChange) return null;
    const dialog = { document: doc, onClose: () => setAct(null), onReread: onChanged, onDone: () => { setAct(null); onChanged(); } };
    return (
        <section className={cn(cardVariants(), 'space-y-default')} aria-labelledby="erp-benefit-changes-heading" id="erp-benefit-changes">
            <div className="flex flex-wrap items-start justify-between gap-tight">
                <div className="min-w-0">
                    <Heading level={2} id="erp-benefit-changes-heading">
                        {t('erp.benefits.changes.title')}
                    </Heading>
                    <p className="text-sm text-content-muted">{t('erp.benefits.changes.hint')}</p>
                </div>
                {doc.can.recordChange && (
                    <Button variant="secondary" size="sm" onClick={() => setAct({ kind: 'record' })} id="erp-benefit-record-change">
                        {t('erp.benefits.changes.record')}
                    </Button>
                )}
            </div>
            {doc.toReport.length > 0 && (
                <InlineNotice variant="warning" id="erp-benefit-to-report" title={t('erp.benefits.changes.toReportTitle')}>
                    {t('erp.benefits.changes.toReport', { changes: doc.toReport.map((k) => words(CHANGE_WORDS[k])).join('; ') })}
                </InlineNotice>
            )}
            {doc.changes.length > 0 && (
                <ul className="divide-y divide-border-subtle">
                    {doc.changes.map((c) => (
                        <li key={c.id} className="space-y-default py-4 first:pt-0 last:pb-0" data-change={c.id}>
                            <div className="flex flex-wrap items-center gap-tight">
                                <p className="min-w-0 break-words text-sm font-medium text-content-emphasis">{c.details.kinds.map((k) => words(CHANGE_WORDS[k])).join('; ')}</p>
                                <StatusBadge variant={CHANGE_STATE_VARIANT[c.state]} size="sm">
                                    {t(c.state === 'WITHDRAWN' ? 'erp.benefits.changes.withdrawn' : `erp.benefits.state.${c.state}`)}
                                </StatusBadge>
                                {c.overdue && <StatusBadge variant="error" size="sm">{t('erp.benefits.changes.late')}</StatusBadge>}
                            </div>
                            <ChangeFacts change={c} />
                            {(c.can.prepare || c.can.withdraw) && (
                                <div className="flex flex-wrap gap-tight">
                                    {c.can.prepare && (
                                        <Button variant="secondary" size="sm" onClick={() => setAct({ kind: 'prepare', change: c })}>
                                            {t('erp.benefits.changes.prepare.open')}
                                        </Button>
                                    )}
                                    {c.can.withdraw && (
                                        <Button variant="ghost" size="sm" onClick={() => setAct({ kind: 'withdraw', change: c })}>
                                            {t('erp.benefits.changes.withdraw.open')}
                                        </Button>
                                    )}
                                </div>
                            )}
                            {c.certificate && (
                                <CertificateCard summary={c.certificate} ofChange viewer={viewer} mandates={mandates.data?.rows ?? null} mandatesFailed={Boolean(mandates.error)} onChanged={onChanged} />
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {act?.kind === 'record' && <RecordChangeModal {...dialog} today={today} />}
            {act?.kind === 'prepare' && <PrepareChangeModal {...dialog} change={act.change} />}
            {act?.kind === 'withdraw' && <WithdrawChangeModal {...dialog} change={act.change} />}
        </section>
    );
}

function ChangeFacts({ change: c }: { change: BenefitChangeView }) {
    const t = useHrT();
    const { details: d } = c;
    return (
        <Facts
            items={[
                { label: t('erp.benefits.changes.receivedOn'), value: formatDate(c.receivedOn) },
                { label: t('erp.benefits.changes.dueOn'), value: formatDate(c.dueOn) },
                ...(d.since ? [{ label: t('erp.benefits.changes.since'), value: formatDate(d.since) }] : []),
                ...(d.diedOn ? [{ label: t('erp.benefits.changes.diedOn'), value: formatDate(d.diedOn) }] : []),
                ...(d.paidLeave
                    ? [
                          { label: t('erp.benefits.changes.paidLeave'), value: t('erp.benefits.absence.option', { from: formatDate(d.paidLeave.from), to: formatDate(d.paidLeave.to) }) },
                          { label: t('erp.benefits.field.order'), value: t('erp.benefits.orderOf', { number: d.paidLeave.orderNumber, date: formatDate(d.paidLeave.orderedOn) }) },
                      ]
                    : []),
                ...(d.otherText ? [{ label: t('erp.benefits.changes.other'), value: d.otherText }] : []),
                { label: t('erp.benefits.changes.logNumber'), value: d.logNumber ?? t('erp.benefits.changes.noDeclaration') },
            ]}
        />
    );
}
