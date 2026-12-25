'use client';

/**
 * One status report (Islestone module 7.4b). A filed one is read: its sections as
 * they were filed, when its figures were read, its hash, its PDF, and the revision
 * it replaced or was replaced by, and to how many people it was sent (7.4c). A draft,
 * for whoever the server says may write (`canWrite`), is written: a text in each
 * section over the figures, saved when the person says so, the figures read again on
 * demand, then filed or discarded. Before it is filed the person reads how many people
 * will be told; who they are, or who read a report, is said nowhere.
 *
 * A save names the version the first unsaved change was made on, so what somebody
 * else saved meanwhile is a conflict the person decides, never overwritten unseen.
 */
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { TextLink } from '@/components/ui/text-link';
import { Textarea } from '@/components/ui/textarea';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { STATUS_REPORT_TEXT_MAX, statusReportPath, statusReportsPath, type StatusReportData, type StatusReportSectionKey, type StatusReportSent, type StatusReportWillSend } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate, formatDateRange, formatDateTime } from '@inflect/ui/lib/format-date';

import { ReportSections } from './ReportSections';
import { ReportStateBadge } from './StatusReportsView';
import { useStatusReport } from './use-status-reports';

/** What a person changed and has not saved, and the version they changed. */
interface Edits {
    version: number;
    texts: Partial<Record<StatusReportSectionKey, string>>;
}

/** What became of a filed report's sending. */
function SentText({ sent }: { sent: StatusReportSent }) {
    const t = useTranslations('modules.pm.statusReports');
    const list = sent.listName;
    if (sent.state === 'SENT' && sent.at) return t(sent.people ? 'report.sentTo' : 'report.sentToNobody', { count: sent.people ?? 0, list, when: formatDateTime(sent.at) });
    return t(sent.state === 'WAITING' ? 'report.sendWaiting' : 'report.sendMissed', { list });
}

/** Whom filing the draft tells, in the sentence the person reads before they file it. */
function useWillSendText(will: StatusReportWillSend | null): string {
    const t = useTranslations('modules.pm.statusReports');
    if (!will) return t('draft.sendsToNobody');
    const list = will.list.name;
    if (!will.sending) return t('draft.sendsOff', { list });
    if (will.list.archived) return t('draft.sendsArchived', { list });
    return [t(will.people > 0 ? 'draft.sends' : 'draft.sendsToNoneOf', { count: will.people, list }), ...(will.leftOut > 0 ? [t('draft.sendsLeftOut', { count: will.leftOut })] : [])].join(' ');
}

function About({ report: r, canWrite, children }: { report: StatusReportData; canWrite: boolean; children?: ReactNode }) {
    const t = useTranslations('modules.pm.statusReports');
    const tenantHref = useTenantHref();
    const { period } = r.facts;
    const toRevision = (id: string) => tenantHref(statusReportPath(r.projectKey, id));
    const byOn = (name: string | null, at: string) => t('report.byOn', { name: name ?? t('formerMember'), when: formatDateTime(at) });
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
                <dd>{formatDateTime(r.factsReadAt)}</dd>
                <dt className="text-content-muted">{t(r.filedAt ? 'report.filed' : 'report.drafted')}</dt>
                <dd className="wrap-anywhere">{r.filedAt ? byOn(r.filedBy, r.filedAt) : r.startedByItself ? t('report.startedByItself', { when: formatDateTime(r.createdAt) }) : byOn(r.createdBy, r.createdAt)}</dd>
                {r.sent && (
                    <>
                        <dt className="text-content-muted">{t('report.sent')}</dt>
                        <dd className="wrap-anywhere" data-testid="pm-status-report-sent">
                            <SentText sent={r.sent} />
                        </dd>
                    </>
                )}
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

export function StatusReportView({ reportId, project, canWrite, back }: { reportId: string; project: { key: string; name: string }; /** Asked on the server; false in an archived project. */ canWrite: boolean; back?: { smart: true } }) {
    const t = useTranslations('modules.pm.statusReports');
    // The destructive-vocabulary guard reads a confirm label under a namespace with no dot.
    const tm = useTranslations('modules');
    const toast = useToast();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { report, error, missing, pdfUrl, refusalOf, ...writes } = useStatusReport(reportId);
    const [edits, setEdits] = useState<Edits | null>(null);
    const [conflict, setConflict] = useState(false);
    const [busy, setBusy] = useState<'save' | 'refresh' | null>(null);
    const [asking, setAsking] = useState<'file' | 'discard' | 'correct' | null>(null);

    const textOf = (key: StatusReportSectionKey) => report?.sections.find((s) => s.key === key)?.text ?? '';
    const changed = edits ? (Object.entries(edits.texts) as Array<[StatusReportSectionKey, string]>).filter(([key, text]) => text.trim() !== textOf(key)) : [];
    const dirty = changed.length > 0;
    useUnsavedChangesWarning(dirty);
    useUnsavedNavigationGuard(dirty, t('draft.leave'));
    const willSendText = useWillSendText(report?.willSend ?? null);

    if (!report) {
        return (
            <DashboardLayout header={{ title: t('report.kind'), ...(back ? { back } : {}) }} data-testid="pm-status-report-page">
                {error ? (
                    <p role="alert" className="text-sm text-content-error">
                        {missing ? t('report.missing') : t('loadFailed')}
                    </p>
                ) : (
                    <p role="status" className="text-sm text-content-muted">
                        {t('loading')}
                    </p>
                )}
            </DashboardLayout>
        );
    }

    const writing = report.state === 'DRAFT' && canWrite;
    const version = edits?.version ?? report.version;
    const list = tenantHref(statusReportsPath(report.projectKey));

    /** Run one write; a refusal is said, and one because somebody else wrote first keeps the person's text on the newer version. */
    async function run(act: () => Promise<unknown>, done?: string): Promise<boolean> {
        try {
            await act();
            setConflict(false);
            if (done) toast.success(done);
            return true;
        } catch (err) {
            const refusal = refusalOf(err);
            if (refusal.conflict) {
                const fresh = await writes.reload().catch(() => undefined);
                if (fresh) setEdits((e) => e && { ...e, version: fresh.version });
                if (dirty) setConflict(true);
                else toast.error(refusal.says);
            } else {
                toast.error(refusal.says);
            }
            return false;
        }
    }
    /** What the person changed, saved; the version to go on from. */
    async function saveTexts(): Promise<number> {
        if (!dirty) return version;
        const saved = await writes.save(changed.map(([key, text]) => ({ key, text: text.trim() || null })), version);
        setEdits(null);
        return saved.version;
    }
    const save = async () => {
        setBusy('save');
        await run(saveTexts, t('draft.saved'));
        setBusy(null);
    };
    const refresh = async () => {
        setBusy('refresh');
        await run(async () => {
            const saved = await writes.refresh(version);
            setEdits((e) => e && { ...e, version: saved.version });
        }, t('draft.refreshed'));
        setBusy(null);
    };
    const discard = () =>
        run(async () => {
            await writes.discard(version);
            setEdits(null);
            router.push(list);
        }, t('draft.discarded'));
    /** Asked for a filing: how many people it tells is read again, since the list may have changed since the page was opened. */
    const askToFile = () => {
        setAsking('file');
        void writes.reload().catch(() => undefined);
    };
    const correct = () => run(async () => router.push(tenantHref(statusReportPath(report.projectKey, (await writes.correct()).id))));

    const editor = (key: StatusReportSectionKey, title: string) => (
        <FormField label={t('draft.text', { section: title })}>
            <Textarea
                id={`pm-status-report-text-${key}`}
                rows={4}
                value={edits?.texts[key] ?? textOf(key)}
                maxLength={STATUS_REPORT_TEXT_MAX}
                placeholder={t('draft.textPlaceholder')}
                onChange={(e) => setEdits((was) => ({ version: was?.version ?? report.version, texts: { ...was?.texts, [key]: e.target.value } }))}
            />
        </FormField>
    );

    return (
        <DashboardLayout
            header={{
                title: report.name,
                description: `${project.name}, ${formatDateRange(report.period.from, report.period.to)}`,
                ...(back ? { back } : {}),
                actions: writing ? (
                    <Button variant="ghost" text={t('draft.discard')} onClick={() => setAsking('discard')} />
                ) : report.filedAt ? (
                    <>
                        <a href={pdfUrl} download className={buttonVariants({ variant: 'secondary' })} id="pm-status-report-pdf">
                            {t('report.pdf')}
                        </a>
                        {canWrite && !report.correction && <Button variant="secondary" text={t('report.correct')} onClick={() => setAsking('correct')} />}
                    </>
                ) : undefined,
            }}
            data-testid="pm-status-report-page"
        >
            <div className="mx-auto w-full max-w-4xl space-y-section" data-report-state={report.state}>
                <ReportStateBadge state={report.state} />
                <About report={report} canWrite={canWrite}>
                    {writing && (
                        <div className="space-y-tight">
                            {report.figuresOutOfDate && <InlineNotice variant="warning">{t('draft.outOfDate', { date: formatDate(report.facts.period.asOf) })}</InlineNotice>}
                            {report.corrects && <p className="text-sm text-content-muted">{t('draft.refreshFiled')}</p>}
                            <Button variant="secondary" size="sm" text={t('draft.refresh')} loading={busy === 'refresh'} disabled={busy !== null} onClick={() => void refresh()} />
                        </div>
                    )}
                </About>
                {writing && <p className="text-sm text-content-default">{t('draft.hint')}</p>}
                <ReportSections report={report} editor={writing ? editor : undefined} />
                {writing && (
                    <div className="sticky bottom-0 z-10 -mx-4 -mb-4 space-y-tight border-t border-border-subtle bg-bg-default px-4 py-3 md:-bottom-6 md:-mx-6 md:-mb-6 md:px-6" data-testid="pm-status-report-footer">
                        {conflict && (
                            <InlineNotice variant="warning">
                                {t('draft.conflict')}{' '}
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    text={t('draft.loadTheirs')}
                                    onClick={() => {
                                        setEdits(null);
                                        setConflict(false);
                                    }}
                                />
                            </InlineNotice>
                        )}
                        <div className="flex flex-wrap items-center gap-tight">
                            <Button variant="primary" text={t('draft.save')} loading={busy === 'save'} disabled={!dirty || busy !== null} onClick={() => void save()} />
                            <Button variant="secondary" text={t('draft.file')} disabled={report.figuresOutOfDate || busy !== null} onClick={askToFile} />
                            {dirty && !conflict && (
                                <span role="status" className="text-xs text-content-muted">
                                    {t('draft.unsaved')}
                                </span>
                            )}
                        </div>
                    </div>
                )}
            </div>
            <ConfirmDialog
                showModal={asking === 'file'}
                setShowModal={() => setAsking(null)}
                tone="warning"
                title={t('draft.fileTitle')}
                description={`${t('draft.fileDescription')} ${willSendText}`}
                confirmLabel={t('draft.fileConfirm')}
                onConfirm={async () => void (await run(async () => writes.file(await saveTexts()), t('draft.filed')))}
            />
            <ConfirmDialog
                showModal={asking === 'discard'}
                setShowModal={() => setAsking(null)}
                tone="danger"
                title={t('draft.discardTitle')}
                description={t('draft.discardDescription')}
                confirmLabel={tm('pm.statusReports.draft.discardConfirm')}
                onConfirm={async () => void (await discard())}
            />
            <ConfirmDialog
                showModal={asking === 'correct'}
                setShowModal={() => setAsking(null)}
                tone="info"
                title={t('report.correctTitle')}
                description={t('report.correctDescription')}
                confirmLabel={t('report.correctConfirm')}
                onConfirm={async () => void (await correct())}
            />
        </DashboardLayout>
    );
}
