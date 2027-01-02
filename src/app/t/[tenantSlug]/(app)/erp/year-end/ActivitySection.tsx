'use client';

/**
 * The national statistics' activity report of the year (Inflect Business
 * P35.1): the worksheets made from the approved statements, the number a
 * person brought back, and what a changed year asks for. Inflect sends
 * nothing to the agency.
 */
import { useTranslations } from 'next-intl';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { InlineNotice } from '@/components/ui/inline-notice';
import { ShadedRow } from '@/components/ui/shaded-row';
import { StatusBadge } from '@/components/ui/status-badge';
import { formatDate } from '@inflect/ui/lib/format-date';
import { statementCodeKey, statementStatusKey, statementStatusVariant } from '@/lib/erp/statements/statements-ui';
import { ACTIVITY_CLOSED_REASONS, ACTIVITY_KEEP_REASONS, ACTIVITY_STATUS_VARIANT, type ActivityHeadWire } from '@/lib/erp/year-end/year-end-ui';
import { Fact } from '../financial-statements/fields';
import { StepSection } from './StepSection';
import type { YearEndPageProps } from './YearEndClient';
import type { ActivityStep } from './YearEndDialogs';

const STEPS: readonly ActivityStep[] = ['submit', 'approve', 'return', 'withdraw', 'keep', 'withdrawNumber'];

function ReportRow({ row, open }: YearEndPageProps & { row: ActivityHeadWire }) {
    const t = useTranslations('modules.erp.yearEnd');
    const sheet = row.reportKind === 'WORKSHEET';
    return (
        <ShadedRow as="li" className="space-y-compact text-sm" data-testid={`erp-year-end-report-${row.revision}`}>
            <div className="flex flex-wrap items-center justify-between gap-compact">
                <span className="font-medium text-content-emphasis">{t(sheet ? 'activity.worksheetNo' : 'activity.outsideNo', { number: row.revision })}</span>
                <StatusBadge variant={statementStatusVariant(ACTIVITY_STATUS_VARIANT, row.reportStatus)}>{t(`activityStatus.${statementStatusKey(ACTIVITY_STATUS_VARIANT, row.reportStatus)}`)}</StatusBadge>
            </div>
            {row.toCorrect && <InlineNotice variant="warning">{t('activity.toCorrect')}</InlineNotice>}
            {row.reportStatus === 'DRAFT' && row.blockerCount > 0 && <p className="text-content-warning">{t('activity.blockers', { count: row.blockerCount })}</p>}
            {row.closedCode && <p className="text-content-muted">{t(`closed.${statementCodeKey(ACTIVITY_CLOSED_REASONS, row.closedCode)}`)}</p>}
            {row.keptCode && <p className="text-content-muted">{t(`keep.${statementCodeKey(ACTIVITY_KEEP_REASONS, row.keptCode)}`)}</p>}
            {row.approvedAlone && <p className="text-content-muted">{t('approvedAlone')}</p>}
            {row.incomingNumber && (
                <dl className="grid grid-cols-2 gap-compact md:grid-cols-4">
                    <Fact label={t('activity.number')} value={row.incomingNumber} />
                    {row.filedOn && <Fact label={t('activity.filedOn')} value={formatDate(row.filedOn)} />}
                    {row.proofRef && <Fact label={t('proof')} value={row.proofRef} />}
                </dl>
            )}
            <div className="flex flex-wrap gap-compact">
                {sheet && (
                    <Button variant="secondary" size="sm" id={`erp-year-end-report-${row.revision}-open`} onClick={() => open({ kind: 'activity-read', row })}>
                        {t('activity.read')}
                    </Button>
                )}
                {row.can.recordFiled && (
                    <Button variant="secondary" size="sm" id={`erp-year-end-report-${row.revision}-filed`} onClick={() => open({ kind: 'activity-number', row })}>
                        {t('activity.recordNumber')}
                    </Button>
                )}
                {STEPS.filter((s) => row.can[s]).map((step) => (
                    <Button
                        key={step}
                        variant={step === 'withdraw' || step === 'withdrawNumber' ? 'ghost' : 'secondary'}
                        size="sm"
                        id={`erp-year-end-report-${row.revision}-${step}`}
                        onClick={() => open({ kind: 'activity-step', step, row })}
                    >
                        {t(`activity.${step}.action`)}
                    </Button>
                ))}
            </div>
        </ShadedRow>
    );
}

export function ActivitySection(page: YearEndPageProps) {
    const t = useTranslations('modules.erp.yearEnd');
    const { data, open, year } = page;
    const { form, items, can, statementsReady, truncated } = data.activityReport;
    const openReport = items.some((i) => ['DRAFT', 'PENDING_APPROVAL', 'APPROVED'].includes(i.reportStatus));
    return (
        <StepSection
            step="ACTIVITY"
            standings={page.standings}
            action={
                <>
                    {can.prepare && !data.noActivity && !items.some((i) => i.reportStatus === 'PENDING_APPROVAL' || i.reportStatus === 'APPROVED') && (
                        <Button variant="secondary" size="sm" icon={<Plus />} id="erp-year-end-activity-add" onClick={() => open({ kind: 'activity-figures' })}>
                            {t('activity.add')}
                        </Button>
                    )}
                    {can.recordNumber && !data.noActivity && !openReport && (
                        <Button variant="ghost" size="sm" id="erp-year-end-activity-number" onClick={() => open({ kind: 'activity-number', row: null })}>
                            {t('activity.recordOutside')}
                        </Button>
                    )}
                </>
            }
        >
            {data.noActivity ? (
                <InlineNotice variant="info">{t('activity.notOwed', { year })}</InlineNotice>
            ) : form ? (
                <dl className="grid grid-cols-2 gap-default md:grid-cols-4" id="erp-year-end-activity-facts">
                    <Fact label={t('activity.form')} value={form.formCode} />
                    <Fact label={t('activity.dueOn')} value={formatDate(form.dueOn)} />
                    <Fact label={t('activity.correctableUntil')} value={formatDate(form.correctableUntil)} />
                </dl>
            ) : (
                <InlineNotice variant="warning">{t('activity.formUnknown', { year })}</InlineNotice>
            )}
            {form && !data.noActivity && <p className="text-sm text-content-muted">{t('notReviewed')}</p>}
            {items.length === 0 ? (
                !data.noActivity && <InlineEmptyState title={t('activity.noReports')} description={t(statementsReady ? 'activity.noReportsHint' : 'activity.statementsFirst')} />
            ) : (
                <ul className="space-y-compact">
                    {items.map((row) => (
                        <ReportRow key={row.id} {...page} row={row} />
                    ))}
                </ul>
            )}
            {truncated && <p className="text-sm text-content-muted">{t('newestOnly', { count: items.length })}</p>}
        </StepSection>
    );
}
