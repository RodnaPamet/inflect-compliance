'use client';

/**
 * What stands over a status report's sections (Islestone module 7.4b): which
 * revision it is and what replaced it, its period, when its figures were read,
 * who filed it, which texts a model drafted (7.4d), whom it was sent to (7.4c), in which
 * zone those times are (`report-clock.ts`) and its hash. And whom filing it
 * would tell, in the sentence a person reads before they do.
 */
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';

import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';
import { reportClock, type ReportClock } from '@/lib/pm/status/report-clock';
import { draftedText } from '@/lib/pm/status/report-document';
import { statusReportPath, type StatusReportData, type StatusReportSent, type StatusReportWillSend } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate, formatDateRange, formatDateTime } from '@inflect/ui/lib/format-date';

/** What became of a filed report's sending. */
function SentText({ sent, clock }: { sent: StatusReportSent; clock: ReportClock }) {
    const t = useTranslations('modules.pm.statusReports');
    const list = sent.listName;
    if (sent.state === 'SENT' && sent.at) return t(sent.people ? 'report.sentTo' : 'report.sentToNobody', { count: sent.people ?? 0, list, when: formatDateTime(clock.at(sent.at)) });
    return t(sent.state === 'WAITING' ? 'report.sendWaiting' : 'report.sendMissed', { list });
}

/** Whom filing the draft tells, in the sentence the person reads before they file it. */
export function useWillSendText(will: StatusReportWillSend | null): string {
    const t = useTranslations('modules.pm.statusReports');
    if (!will) return t('draft.sendsToNobody');
    const list = will.list.name;
    if (!will.sending) return t('draft.sendsOff', { list });
    if (will.list.archived) return t('draft.sendsArchived', { list });
    return [t(will.people > 0 ? 'draft.sends' : 'draft.sendsToNoneOf', { count: will.people, list }), ...(will.leftOut > 0 ? [t('draft.sendsLeftOut', { count: will.leftOut })] : [])].join(' ');
}

export function ReportAbout({ report: r, canWrite, children }: { report: StatusReportData; canWrite: boolean; children?: ReactNode }) {
    const t = useTranslations('modules.pm.statusReports');
    const tenantHref = useTenantHref();
    const drafted = draftedText(r.sections, (key, values) => t(key, values));
    const { period } = r.facts;
    const clock = reportClock(period.timeZone);
    const time = (at: string) => formatDateTime(clock.at(at));
    const toRevision = (id: string) => tenantHref(statusReportPath(r.projectKey, id));
    const byOn = (name: string | null, at: string) => t('report.byOn', { name: name ?? t('formerMember'), when: time(at) });
    return (
        <div className="space-y-tight">
            {r.state === 'REPLACED' && r.correction && (
                <InlineNotice variant="warning">
                    {t('report.replaced')} <TextLink href={toRevision(r.correction.id)}>{t('report.openCorrection', { revision: r.correction.revision })}</TextLink>
                </InlineNotice>
            )}
            {r.state === 'FILED' && r.correction && canWrite && (
                <InlineNotice variant="info">
                    {t('report.beingCorrected')} <TextLink href={toRevision(r.correction.id)}>{t('report.openCorrection', { revision: r.correction.revision })}</TextLink>
                </InlineNotice>
            )}
            {r.corrects && (
                <p className="text-sm text-content-default">
                    {t(r.filedAt ? 'report.corrects' : 'report.correctsDraft', { revision: r.corrects.revision })} <TextLink href={toRevision(r.corrects.id)}>{t('report.openCorrected', { revision: r.corrects.revision })}</TextLink>
                </p>
            )}
            <dl className="grid grid-cols-1 gap-x-default gap-y-tight text-sm sm:grid-cols-[max-content_1fr]" data-testid="pm-status-report-about">
                <dt className="text-content-muted">{t('report.period')}</dt>
                <dd>{formatDateRange(r.period.from, r.period.to)}</dd>
                <dt className="text-content-muted">{t('report.figuresRead')}</dt>
                <dd>{time(r.factsReadAt)}</dd>
                <dt className="text-content-muted">{t(r.filedAt ? 'report.filed' : 'report.drafted')}</dt>
                <dd className="wrap-anywhere">{r.filedAt ? byOn(r.filedBy, r.filedAt) : r.startedByItself ? t('report.startedByItself', { when: time(r.createdAt) }) : byOn(r.createdBy, r.createdAt)}</dd>
                {drafted && (
                    <>
                        <dt className="text-content-muted">{t('report.aiText')}</dt>
                        <dd className="wrap-anywhere" data-testid="pm-status-report-ai-text">
                            {drafted}
                        </dd>
                    </>
                )}
                {r.sent && (
                    <>
                        <dt className="text-content-muted">{t('report.sent')}</dt>
                        <dd className="wrap-anywhere" data-testid="pm-status-report-sent">
                            <SentText sent={r.sent} clock={clock} />
                        </dd>
                    </>
                )}
                <dt className="text-content-muted">{t('report.times')}</dt>
                <dd>{t('report.timesIn', { zone: clock.zone })}</dd>
                {r.contentHash && (
                    <>
                        <dt className="text-content-muted">{t('report.contentHash')}</dt>
                        <dd className="break-all text-xs" data-testid="pm-status-report-hash">
                            {r.contentHash}
                        </dd>
                    </>
                )}
            </dl>
            {/* A report on a period that ran on past the day its figures were read ends that day. */}
            {period.asOf < period.to && <p className="text-sm text-content-muted">{t('report.partial', { date: formatDate(period.asOf) })}</p>}
            {r.filedAt && <p className="text-sm text-content-muted">{t('report.frozen', { date: formatDate(period.asOf) })}</p>}
            {children}
        </div>
    );
}
