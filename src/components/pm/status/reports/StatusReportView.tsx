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
 * Where the server offers it, a model drafts the texts (7.4d) and they come into the
 * fields as unsaved changes, never over a person's words (`./text-draft.ts`).
 *
 * A save names the version the first unsaved change was made on, so what somebody
 * else saved meanwhile is a conflict the person decides, never overwritten unseen.
 */
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { useIsGuest } from '@/components/guest/guest-view';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Button } from '@/components/ui/button';
import { buttonVariants } from '@/components/ui/button-variants';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { InlineNotice } from '@/components/ui/inline-notice';
import { Textarea } from '@/components/ui/textarea';
import { useUnsavedChangesWarning, useUnsavedNavigationGuard } from '@/lib/hooks/use-unsaved-changes-warning';
import { STATUS_REPORT_DRAFTED_SECTIONS, STATUS_REPORT_TEXT_MAX, statusReportPath, statusReportsPath, type StatusReportSectionKey } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import { ReportAbout, useWillSendText } from './ReportAbout';
import { ReportSections } from './ReportSections';
import { ReportStateBadge } from './StatusReportsView';
import { hidesOwnText, markOf, NOTHING_YET, offeredText, putBack, saved, textOf, theirs, toSave, withDraftFor, write, type Work } from './text-draft';
import { DraftedText, TextDraftBar } from './TextDraft';
import { useStatusReport, useTextOffer } from './use-status-reports';
import { useTextDraft } from './use-text-draft';

export function StatusReportView({ reportId, project, canWrite, back }: { reportId: string; project: { key: string; name: string; isPrivate?: boolean }; /** Asked on the server; false in an archived project. */ canWrite: boolean; back?: { smart: true } }) {
    const t = useTranslations('modules.pm.statusReports');
    // The destructive-vocabulary guard reads a confirm label under a namespace with no dot, and the guard of
    // message keys reads a file with two namespaces only while each has one name: hence `ReportAbout`'s own file.
    const tm = useTranslations('modules');
    const toast = useToast();
    const guest = useIsGuest();
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { report, error, missing, pdfUrl, refusalOf, ...writes } = useStatusReport(reportId);
    const [work, setWork] = useState<Work>(NOTHING_YET);
    const [conflict, setConflict] = useState(false);
    const [busy, setBusy] = useState<'save' | 'refresh' | null>(null);
    const [asking, setAsking] = useState<'file' | 'discard' | 'correct' | null>(null);

    const changed = report ? toSave(report, work) : [];
    const dirty = changed.length > 0;
    useUnsavedChangesWarning(dirty);
    useUnsavedNavigationGuard(dirty, t('draft.leave'));
    const willSendText = useWillSendText(report?.willSend ?? null);
    const writing = report?.state === 'DRAFT' && canWrite;
    const offer = useTextOffer(reportId, writing);
    const ai = useTextDraft(report, work, setWork, {
        ask: writes.draftText,
        tellTakenBack: writes.takeBackText,
        otherRefusal: async (err) => {
            const refusal = refusalOf(err);
            if (refusal.conflict) await reread();
            return refusal.says;
        },
    });

    /** Read what somebody else saved, and go on from there with what is not saved here. */
    async function reread(): Promise<void> {
        const fresh = await writes.reload().catch(() => undefined);
        if (fresh) setWork((w) => (w.edits ? { ...w, edits: { ...w.edits, version: fresh.version } } : w));
    }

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

    const shown = report;
    const version = work.edits?.version ?? report.version;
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
                await reread();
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
        const after = await writes.save(changed, version);
        setWork(saved);
        return after.version;
    }
    const save = async () => {
        setBusy('save');
        await run(saveTexts, t('draft.saved'));
        setBusy(null);
    };
    const refresh = async () => {
        setBusy('refresh');
        await run(async () => {
            const { version: next } = await writes.refresh(version);
            setWork((w) => (w.edits ? { ...w, edits: { ...w.edits, version: next } } : w));
        }, t('draft.refreshed'));
        setBusy(null);
    };
    const discard = () =>
        run(async () => {
            await writes.discard(version);
            setWork(NOTHING_YET);
            router.push(list);
        }, t('draft.discarded'));
    /** Asked for a filing: how many people it tells is read again, since the list may have changed since the page was opened. */
    const askToFile = () => {
        setAsking('file');
        void writes.reload().catch(() => undefined);
    };
    const correct = () => run(async () => router.push(tenantHref(statusReportPath(report.projectKey, (await writes.correct()).id))));

    const editor = (key: StatusReportSectionKey, title: string) => (
        <div className="space-y-tight">
            <FormField label={t('draft.text', { section: title })}>
                <Textarea
                    id={`pm-status-report-text-${key}`}
                    rows={4}
                    value={textOf(shown, work, key)}
                    maxLength={STATUS_REPORT_TEXT_MAX}
                    placeholder={t('draft.textPlaceholder')}
                    onChange={(e) => setWork(write(shown, work, key, e.target.value))}
                />
            </FormField>
            <DraftedText title={title} mark={markOf(shown, work, key)} offered={offeredText(work, key)} hidesOwn={hidesOwnText(work, key)} onUse={() => setWork(withDraftFor(shown, work, key))} onPutBack={() => setWork(putBack(shown, work, key))} />
        </div>
    );
    const byModel = writing ? STATUS_REPORT_DRAFTED_SECTIONS.filter((key) => markOf(shown, work, key)) : [];
    const fileText = [t('draft.fileDescription'), ...(byModel.length > 0 ? [t('draft.ai.fileCheck', { sections: byModel.map((key) => t(`sections.${key}`)).join(', ') })] : []), willSendText].join(' ');

    return (
        <DashboardLayout
            header={{
                title: report.name,
                description: <ProjectName isPrivate={project.isPrivate}>{`${project.name}, ${formatDateRange(report.period.from, report.period.to)}`}</ProjectName>,
                ...(back ? { back } : {}),
                actions: writing ? (
                    <Button variant="ghost" text={t('draft.discard')} onClick={() => setAsking('discard')} />
                ) : report.filedAt ? (
                    <>
                        {!guest && (
                            <a href={pdfUrl} download className={buttonVariants({ variant: 'secondary' })} id="pm-status-report-pdf">
                                {t('report.pdf')}
                            </a>
                        )}
                        {canWrite && !report.correction && <Button variant="secondary" text={t('report.correct')} onClick={() => setAsking('correct')} />}
                    </>
                ) : undefined,
            }}
            data-testid="pm-status-report-page"
        >
            <div className="mx-auto w-full max-w-4xl space-y-section" data-report-state={report.state}>
                <ReportStateBadge state={report.state} />
                <ReportAbout report={report} canWrite={canWrite}>
                    {writing && (
                        <div className="space-y-tight">
                            {report.figuresOutOfDate && <InlineNotice variant="warning">{t('draft.outOfDate', { date: formatDate(report.facts.period.asOf) })}</InlineNotice>}
                            {report.corrects && <p className="text-sm text-content-muted">{t('draft.refreshFiled')}</p>}
                            <Button variant="secondary" size="sm" text={t('draft.refresh')} loading={busy === 'refresh'} disabled={busy !== null} onClick={() => void refresh()} />
                        </div>
                    )}
                </ReportAbout>
                {writing && <p className="text-sm text-content-default">{t('draft.hint')}</p>}
                {writing && <TextDraftBar offer={offer} asking={ai.asking} says={ai.says} held={work.draft !== null} figuresOutOfDate={report.figuresOutOfDate} disabled={busy !== null} onDraft={() => void ai.draftText()} onTakeBack={ai.takeDraftBack} />}
                <ReportSections report={report} editor={writing ? editor : undefined} />
                {writing && (
                    <div className="sticky bottom-0 z-10 max-md:bottom-[var(--uploads-panel-height,0px)] -mx-4 -mb-4 space-y-tight border-t border-border-subtle bg-bg-default px-4 py-3 md:-bottom-6 md:-mx-6 md:-mb-6 md:px-6" data-testid="pm-status-report-footer">
                        {conflict && (
                            <InlineNotice variant="warning">
                                {t('draft.conflict')}{' '}
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    text={t('draft.loadTheirs')}
                                    onClick={() => {
                                        setWork(theirs);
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
                description={fileText}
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
