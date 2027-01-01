'use client';

/**
 * One request to open a month again (Inflect Business P18): why, who asked,
 * who decided, and what the approval undid. Approve and Reject are offered to
 * an approver, and to the person who asked only where the book lets one person
 * approve; the person who asked may withdraw.
 */
import { useState } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { Sheet } from '@/components/ui/sheet';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDateTime } from '@inflect/ui/lib/format-date';
import { ERP_REOPENING_CODES } from '@/lib/erp/close/codes';
import {
    CLOSE_CLOSED_CODES,
    CLOSE_REOPENING_VARIANT,
    closeBase,
    closeCodeKey,
    closeRunHref,
    closeVariant,
    type CloseReopeningRow,
    type CloseRights,
} from '@/lib/erp/close/close-ui';
import { packetHref } from '@/lib/erp/filing/filing-ui';
import { taxPackageVariant, TAX_SERVICES } from '@/lib/erp/tax-ui';
import { useTenantContext } from '@/lib/tenant-context-provider';
import { DecisionModal, type CloseDecisionStep } from './DecisionModal';
import { useClosePeople } from './use-people';

export function ReopeningSheet({
    bookId,
    reopening,
    rights,
    onClose,
    onChanged,
}: {
    bookId: string;
    reopening: CloseReopeningRow;
    rights: CloseRights;
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = useTranslations('modules');
    const toast = useToast();
    const nameOf = useClosePeople(rights.userId);
    const { tenantSlug } = useTenantContext();
    const [step, setStep] = useState<CloseDecisionStep | null>(null);
    const waiting = reopening.reopeningStatus === 'REQUESTED';
    const own = reopening.requestedByUserId === rights.userId;
    const steps: CloseDecisionStep[] = !waiting
        ? []
        : [
              ...(rights.approve && (!own || rights.onePersonAllowed) ? (['approve', 'reject'] as const) : []),
              ...(own && rights.prepare ? (['withdraw'] as const) : []),
          ];
    const { effects } = reopening;
    const files = effects?.filesToCheck ?? [];
    const title = t('erp.close.reopen.sheetTitle', { month: reopening.periodCode });

    const facts = [
        { label: t('erp.close.reopen.reason'), value: t(`erp.close.reopeningCode.${closeCodeKey(ERP_REOPENING_CODES, reopening.requestCode)}`) },
        { label: t('erp.close.evidence'), value: reopening.evidenceReference },
        { label: t('erp.close.reopen.colAskedBy'), value: `${nameOf(reopening.requestedByUserId)}, ${formatDateTime(reopening.createdAt)}` },
        ...(reopening.decidedAt ? [{ label: t('erp.close.decidedBy'), value: `${nameOf(reopening.decidedByUserId)}, ${formatDateTime(reopening.decidedAt)}` }] : []),
        ...(reopening.closedCode ? [{ label: t('erp.close.decisionReason'), value: t(`erp.close.closed.${closeCodeKey(CLOSE_CLOSED_CODES, reopening.closedCode)}`) }] : []),
    ];

    return (
        <Sheet open onOpenChange={(open) => !open && onClose()} size="lg" title={title}>
            <Sheet.Header title={title} description={t('erp.close.reopen.sheetDescription')} />
            <Sheet.Body>
                <div className="space-y-section" id="erp-close-reopening">
                    <div className="flex flex-wrap items-center gap-compact">
                        <StatusBadge variant={closeVariant(CLOSE_REOPENING_VARIANT, reopening.reopeningStatus)}>
                            {t(`erp.close.reopeningStatus.${closeCodeKey(CLOSE_REOPENING_VARIANT, reopening.reopeningStatus)}`)}
                        </StatusBadge>
                        {reopening.approvedAlone && <StatusBadge variant="warning">{t('erp.close.approvedAlone')}</StatusBadge>}
                        {steps.map((s) => (
                            <Button key={s} variant="secondary" size="sm" onClick={() => setStep(s)} id={`erp-close-reopening-${s}`}>
                                {t(`erp.close.step.${s}`)}
                            </Button>
                        ))}
                    </div>
                    {waiting && steps[0] !== 'approve' && (
                        <InlineNotice variant="info" id="erp-close-reopening-waits">
                            {t(own && !rights.onePersonAllowed ? 'erp.close.waitsForOther' : 'erp.close.waitsForApprover')}
                        </InlineNotice>
                    )}
                    <dl className="grid grid-cols-1 gap-compact text-sm md:grid-cols-2">
                        {facts.map((f) => (
                            <div key={f.label} className="min-w-0">
                                <dt className="text-content-muted">{f.label}</dt>
                                <dd className="break-words text-content-default">{f.value}</dd>
                            </div>
                        ))}
                    </dl>
                    {reopening.closeRunId && (
                        <p className="text-sm">
                            <Link href={closeRunHref(tenantSlug, bookId, reopening.closeRunId)} prefetch={false} className="text-content-emphasis underline">
                                {t('erp.close.reopen.openClose')}
                            </Link>
                        </p>
                    )}
                    {effects && (
                        <section className="space-y-default" aria-label={t('erp.close.effects.title')} id="erp-close-reopening-effects">
                            <Heading level={2}>{t('erp.close.effects.title')}</Heading>
                            <ul className="space-y-tight text-sm text-content-default">
                                <li>{t('erp.close.effects.packagesInvalidated', { count: effects.packagesInvalidated.length })}</li>
                                <li>{t('erp.close.effects.packagesToCorrect', { count: effects.packagesToCorrect.length })}</li>
                                <li>{t('erp.close.effects.statementsInvalidated', { count: effects.statementsInvalidated.length })}</li>
                                <li>{t('erp.close.effects.statementsToCorrect', { count: effects.statementsToCorrect.length })}</li>
                                {effects.filesToCheck && <li>{t('erp.close.effects.filesToCheck', { count: effects.filesToCheck.length })}</li>}
                            </ul>
                            {effects.packagesToCorrect.length + files.length > 0 && (
                                <ul className="space-y-compact text-sm">
                                    {effects.packagesToCorrect.map((p) => (
                                        <ShadedRow as="li" key={p.id} className="flex flex-wrap items-center gap-compact">
                                            <Link href={`/t/${tenantSlug}/erp/tax/packages/${p.id}`} prefetch={false} className="text-content-emphasis underline">
                                                {TAX_SERVICES.some((s) => s === p.taxService) ? t(`erp.tax.service.${p.taxService}`) : t('erp.close.effects.package')}
                                            </Link>
                                            <StatusBadge variant={taxPackageVariant(p.packageStatus as Parameters<typeof taxPackageVariant>[0])}>
                                                {t(`erp.taxPackage.status.${p.packageStatus}`)}
                                            </StatusBadge>
                                        </ShadedRow>
                                    ))}
                                    {files.map((f) => (
                                        <ShadedRow as="li" key={f.id}>
                                            <Link href={packetHref(tenantSlug, f.id)} prefetch={false} className="text-content-emphasis underline">
                                                {t(`erp.filings.service.${f.filingService}`)}
                                            </Link>
                                        </ShadedRow>
                                    ))}
                                </ul>
                            )}
                        </section>
                    )}
                </div>
            </Sheet.Body>
            {step && (
                <DecisionModal
                    subject="reopening"
                    step={step}
                    path={`${closeBase(bookId)}/reopenings/${reopening.id}`}
                    version={reopening.version}
                    own={own}
                    onClose={() => setStep(null)}
                    onStale={() => {
                        setStep(null);
                        toast.error(t('erp.close.refusal.ERP_STALE_VERSION'));
                        onChanged();
                    }}
                    onDone={() => {
                        setStep(null);
                        toast.success(t(`erp.close.decide.reopening.${step}.done`));
                        onChanged();
                    }}
                />
            )}
        </Sheet>
    );
}
