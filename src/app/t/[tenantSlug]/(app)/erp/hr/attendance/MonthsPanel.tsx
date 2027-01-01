'use client';

/**
 * The month for payroll (Inflect Business P22.3): what is in the way, who was
 * to start and is not in the month, the hours and days approving would hand over, and approving or reopening it.
 * An approval names the revision and the contents on screen, so what is
 * approved is what was read; when either moved, the month is read again and
 * the person decides again.
 */
import { useState, type ReactNode } from 'react';
import { ListPageShell } from '@/components/layout/ListPageShell';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { Heading } from '@/components/ui/typography';
import { formatDate, formatDateShort, formatDateTime, formatMonthYear } from '@inflect/ui/lib/format-date';
import type { HrAccess, MonthView } from '@/lib/erp/hr/wire';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import {
    ERP_STALE,
    groupBlockers,
    type BlockerGroup,
    hrTimePath,
    mayOfferMonthApproval,
    MONTH_APPROVAL_PAUSED,
    MONTH_PREVIEW_CHANGED,
    MONTH_STATE_VARIANT,
} from '../_time/time-ui';
import { useHrSend, useHrTimeT } from '../_time/use-hr-time';
import { MonthLinesTable } from './MonthLinesTable';
import { ReopenMonthModal } from './ReopenMonthModal';

type MonthSummary = Omit<MonthView, 'lines' | 'blockers' | 'warnings'>;
type Notice = { tone: 'success' | 'error'; text: string } | null;
/** How many days a blocker names before it counts the rest. */
const DAYS_NAMED = 5;

export function MonthsPanel({ access, month, controls, onMonth }: { access: HrAccess; month: string; controls: ReactNode; onMonth: (month: string) => void }) {
    const t = useHrTimeT();
    const { data: months, mutate: rereadMonths } = useTenantSWR<{ items: MonthSummary[] }>(hrTimePath.months);
    const others = (months?.items ?? []).filter((item) => item.periodCode !== month && item.state !== 'OPEN');
    return (
        <>
            <ListPageShell.Filters className="space-y-default">{controls}</ListPageShell.Filters>
            <ListPageShell.Body>
                <div className="space-y-section md:min-h-0 md:flex-1 md:overflow-y-auto">
                    <MonthDetail key={month} month={month} approvalOpen={access.timeApprovalOpen} onChanged={() => void rereadMonths()} />
                    {others.length > 0 && (
                        <section className="space-y-compact" aria-labelledby="hr-months-others">
                            <Heading level={2} id="hr-months-others">
                                {t('erp.hrTime.month.others')}
                            </Heading>
                            <ul className="flex flex-wrap gap-compact">
                                {others.map((item) => (
                                    <li key={`${item.bookId}-${item.periodCode}`} className="flex items-center gap-tight">
                                        <Button variant="ghost" size="sm" onClick={() => onMonth(item.periodCode)}>
                                            {formatMonthYear(`${item.periodCode}-01`)}
                                        </Button>
                                        <StatusBadge variant={MONTH_STATE_VARIANT[item.state]} size="sm">
                                            {t(`erp.hrTime.month.state.${item.state}`)}
                                        </StatusBadge>
                                    </li>
                                ))}
                            </ul>
                        </section>
                    )}
                </div>
            </ListPageShell.Body>
        </>
    );
}

function BlockerItems({ items, testId }: { items: readonly BlockerGroup[]; testId: string }) {
    const t = useHrTimeT();
    return (
        <ul className="space-y-tight text-sm" data-testid={testId}>
            {items.map((item) => (
                <li key={item.key}>
                    {item.employmentNumber && <span className="font-medium">{item.employmentNumber}: </span>}
                    {t(`erp.hrTime.month.blocker.${item.code}`)}
                    {item.days.length > 0 && (
                        <span className="text-content-muted">
                            {' '}
                            {item.days.length === 1 ? formatDate(item.days[0]) : item.days.slice(0, DAYS_NAMED).map((day) => formatDateShort(day)).join(', ')}
                            {item.days.length > DAYS_NAMED && ` ${t('erp.hrTime.month.moreDays', { count: item.days.length - DAYS_NAMED })}`}
                        </span>
                    )}
                </li>
            ))}
        </ul>
    );
}

function MonthDetail({ month, approvalOpen, onChanged }: { month: string; approvalOpen: boolean; onChanged: () => void }) {
    const t = useHrTimeT();
    const send = useHrSend();
    const { data, error, mutate } = useTenantSWR<MonthView>(hrTimePath.month(month));
    // The month as it was when approval was asked for: a fresh read behind the question is not what the person read.
    const [asking, setAsking] = useState<MonthView | null>(null);
    const [reopening, setReopening] = useState(false);
    // The switch may be turned off while the page is open; the server's refusal says so.
    const [pausedSince, setPausedSince] = useState(false);
    const [notice, setNotice] = useState<Notice>(null);
    const open = approvalOpen && !pausedSince;
    const name = formatMonthYear(`${month}-01`);

    async function approve() {
        if (!asking) return;
        setNotice(null);
        const result = await send(
            hrTimePath.approveMonth(month),
            { expectedRevision: asking.revision, contentHash: asking.contentHash },
            t('erp.hrTime.month.approveFailed'),
        );
        void mutate();
        if (result.ok) {
            setNotice({ tone: 'success', text: t('erp.hrTime.month.approved', { month: name }) });
            onChanged();
            return;
        }
        if (result.reason === MONTH_APPROVAL_PAUSED) return setPausedSince(true);
        const moved = result.reason === MONTH_PREVIEW_CHANGED || result.reason === ERP_STALE;
        setNotice({ tone: 'error', text: moved ? t('erp.hrTime.month.changed') : result.message });
    }

    if (error && !data) {
        return <InlineNotice variant="error">{t('erp.hrTime.common.loadFailed')}</InlineNotice>;
    }
    if (!data) return <p className="text-sm text-content-muted">{t('erp.hrTime.month.reading')}</p>;

    const blockers = groupBlockers(data.blockers);
    const warnings = groupBlockers(data.warnings);
    const settled = data.state === 'APPROVED';
    return (
        <div className="space-y-section" data-testid="hr-month-detail">
            <section className="space-y-default" aria-labelledby="hr-month-heading">
                <div className="flex flex-wrap items-center justify-between gap-compact">
                    <div className="flex flex-wrap items-center gap-compact">
                        <Heading level={2} id="hr-month-heading">
                            {name}
                        </Heading>
                        <StatusBadge variant={MONTH_STATE_VARIANT[data.state]} size="sm">
                            {t(`erp.hrTime.month.state.${data.state}`)}
                        </StatusBadge>
                    </div>
                    <div className="flex flex-wrap gap-compact">
                        {data.can.reopen && data.version !== null && (
                            <Button variant="secondary" size="sm" onClick={() => setReopening(true)} id="hr-month-reopen">
                                {t('erp.hrTime.month.reopen')}
                            </Button>
                        )}
                        {mayOfferMonthApproval(data, open) && (
                            <Button variant="primary" size="sm" onClick={() => setAsking(data)} id="hr-month-approve">
                                {t('erp.hrTime.month.approve')}
                            </Button>
                        )}
                    </div>
                </div>
                {settled && data.approvedAt && (
                    <p className="text-sm text-content-muted">
                        {data.approvedByName
                            ? t('erp.hrTime.month.approvedBy', { who: data.approvedByName, when: formatDateTime(data.approvedAt), revision: data.revision })
                            : t('erp.hrTime.month.approvedAt', { when: formatDateTime(data.approvedAt), revision: data.revision })}
                    </p>
                )}
                {data.state === 'REOPENED' && data.reopenCause && (
                    <p className="text-sm text-content-muted">
                        {t('erp.hrTime.month.reopenedFor', {
                            cause: t(`erp.hrTime.month.cause.${data.reopenCause}`),
                            when: data.reopenedAt ? formatDateTime(data.reopenedAt) : '',
                        })}
                    </p>
                )}
                {notice && (
                    <InlineNotice variant={notice.tone} id="hr-month-notice">
                        {notice.text}
                    </InlineNotice>
                )}
                {!open && !settled && (
                    <InlineNotice variant="warning" id="hr-month-paused">
                        {t('erp.hrTime.month.paused')}
                    </InlineNotice>
                )}
            </section>

            {blockers.length > 0 && (
                <section className="space-y-compact" aria-labelledby="hr-month-blockers-heading">
                    <Heading level={3} id="hr-month-blockers-heading">
                        {t('erp.hrTime.month.blockers')}
                    </Heading>
                    <BlockerItems items={blockers} testId="hr-month-blockers" />
                </section>
            )}
            {warnings.length > 0 && (
                <InlineNotice variant="warning" id="hr-month-warnings" title={t('erp.hrTime.month.warnings')}>
                    <BlockerItems items={warnings} testId="hr-month-warnings-list" />
                </InlineNotice>
            )}

            <section className="space-y-compact" aria-labelledby="hr-month-lines-heading">
                <Heading level={3} id="hr-month-lines-heading">
                    {t(settled ? 'erp.hrTime.month.linesApproved' : 'erp.hrTime.month.linesPreview')}
                </Heading>
                <MonthLinesTable lines={data.lines} />
            </section>

            <ConfirmDialog
                showModal={asking !== null}
                setShowModal={(next) => {
                    if (!next) setAsking(null);
                }}
                tone="info"
                title={t('erp.hrTime.month.approveTitle', { month: name })}
                description={[t('erp.hrTime.month.approveBody'), ...((asking?.warnings.length ?? 0) > 0 ? [t('erp.hrTime.month.approveWithout')] : [])].join(' ')}
                confirmLabel={t('erp.hrTime.month.approve')}
                cancelLabel={t('erp.hrTime.common.goBack')}
                onConfirm={approve}
                onCancel={() => setAsking(null)}
            />
            {reopening && data.version !== null && (
                <ReopenMonthModal
                    month={month}
                    version={data.version}
                    onClose={() => setReopening(false)}
                    onStale={() => void mutate()}
                    onDone={() => {
                        setReopening(false);
                        setNotice({ tone: 'success', text: t('erp.hrTime.month.reopened', { month: name }) });
                        void mutate();
                        onChanged();
                    }}
                />
            )}
        </div>
    );
}
