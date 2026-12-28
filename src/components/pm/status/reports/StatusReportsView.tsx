'use client';

/**
 * A project's status reports (Islestone module 7.4b): what it reports on, each with
 * the period that comes next, whom its filed reports are sent to and whether its
 * drafts start by themselves (7.4c), and every report drafted or filed, the last
 * drafted first. Whoever the server says may write (`canWrite`) sets one up, changes
 * and archives it, and starts a draft; everybody else reads.
 */
import { Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useState } from 'react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { useIsGuest } from '@/components/guest/guest-view';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { WhoMayChange } from '@/components/pm/settings/WhoMayChange';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/hooks';
import { InlineEmptyState } from '@/components/ui/inline-empty-state';
import { StatusBadge } from '@/components/ui/status-badge';
import { TextLink } from '@/components/ui/text-link';
import type { ReportClock } from '@/lib/pm/status/report-clock';
import { statusReportPath, type StatusReportDefinitionData, type StatusReportListRow, type StatusReportState } from '@/lib/pm/status/report-types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import { DefinitionDialog } from './DefinitionDialog';
import { StartDraftDialog } from './StartDraftDialog';
import { reportRefusal, useDefinitionWrites, useStatusReportDefinitions, useStatusReportList } from './use-status-reports';

export interface StatusReportsProject {
    id: string;
    key: string;
    name: string;
    /** Only its people and the Owners see it (8.4d). */
    isPrivate?: boolean;
    archived: boolean;
}

const STATE_BADGE = { DRAFT: 'info', FILED: 'success', REPLACED: 'neutral' } as const satisfies Record<StatusReportState, string>;

export function ReportStateBadge({ state }: { state: StatusReportState }) {
    const t = useTranslations('modules.pm.statusReports');
    return (
        <StatusBadge variant={STATE_BADGE[state]} tone="solid" size="sm">
            {t(`state.${state}`)}
        </StatusBadge>
    );
}

/** Whom its filed reports are sent to and whether its drafts start by themselves; one sentence where the deployment does neither. */
function SendingLines({ definition: d, sending }: { definition: StatusReportDefinitionData; sending: boolean }) {
    const t = useTranslations('modules.pm.statusReports');
    const list = d.recipientList;
    if (!sending) return list || d.autoDraft ? <p className="text-sm text-content-muted">{t('definitions.sendingOff')}</p> : null;
    return (
        <>
            <p className="text-sm text-content-default wrap-anywhere">{!list ? t('definitions.sentToNobody') : t(list.archived ? 'definitions.sentToArchived' : 'definitions.sentTo', { list: list.name })}</p>
            {d.autoDraft && <p className="text-sm text-content-default wrap-anywhere">{d.autoDraftHeld ? t(`definitions.held.${d.autoDraftHeld}`, { name: d.owner?.name ?? t('formerMember') }) : t('definitions.autoDraft')}</p>}
        </>
    );
}

function DefinitionCard({ definition: d, canWrite, sending, onStart, onEdit, onArchive }: { definition: StatusReportDefinitionData; canWrite: boolean; sending: boolean; onStart: () => void; onEdit: () => void; onArchive: (archived: boolean) => void }) {
    const t = useTranslations('modules.pm.statusReports');
    const headingId = `pm-status-report-definition-${d.id}`;
    return (
        <section aria-labelledby={headingId} className="space-y-tight rounded-lg border border-border-subtle p-4" data-testid="pm-status-report-definition">
            <Heading level={3} id={headingId} className="wrap-anywhere">
                {d.name}
            </Heading>
            <p className="text-sm text-content-muted">
                {t(`frequency.${d.frequency}`)} · {d.owner ? t('definitions.writer', { name: d.owner.name ?? t('formerMember') }) : t('definitions.unassigned')}
            </p>
            {!d.archived && (
                <>
                    <p className="text-sm text-content-default">{t('definitions.next', { period: formatDateRange(d.next.from, d.next.to) })}</p>
                    <SendingLines definition={d} sending={sending} />
                </>
            )}
            {canWrite && (
                <div className="flex flex-wrap gap-tight">
                    {d.archived ? (
                        <Button variant="secondary" size="sm" text={t('definitions.restore')} aria-label={t('definitions.restoreNamed', { name: d.name })} onClick={() => onArchive(false)} />
                    ) : (
                        <>
                            <Button variant="secondary" size="sm" text={t('definitions.start')} aria-label={t('definitions.startNamed', { name: d.name })} onClick={onStart} />
                            <Button variant="ghost" size="sm" text={t('definitions.edit')} aria-label={t('definitions.editNamed', { name: d.name })} onClick={onEdit} />
                            <Button variant="ghost" size="sm" text={t('definitions.archive')} aria-label={t('definitions.archiveNamed', { name: d.name })} onClick={() => onArchive(true)} />
                        </>
                    )}
                </div>
            )}
        </section>
    );
}

function ReportRow({ projectKey, report: r, clock }: { projectKey: string; report: StatusReportListRow; clock: ReportClock }) {
    const t = useTranslations('modules.pm.statusReports');
    const tenantHref = useTenantHref();
    const name = r.by ?? t('formerMember');
    const day = (at: string) => formatDate(clock.at(at));
    return (
        <li className="flex flex-col gap-x-default gap-y-1 border-t border-border-subtle py-3 first:border-t-0 sm:flex-row sm:items-center sm:justify-between" data-testid="pm-status-report-row">
            <div className="min-w-0 space-y-1">
                <TextLink href={tenantHref(statusReportPath(projectKey, r.id))} className="text-sm wrap-anywhere">
                    {r.name}, {formatDateRange(r.period.from, r.period.to)}
                </TextLink>
                <p className="text-xs text-content-muted">
                    {r.revision > 1 && <>{t('list.revision', { revision: r.revision })} · </>}
                    {r.filedAt ? t('list.filedBy', { name, date: day(r.filedAt) }) : r.startedByItself ? t('list.startedByItself', { date: day(r.createdAt) }) : t('list.draftedBy', { name, date: day(r.createdAt) })}
                </p>
            </div>
            <span className="shrink-0">
                <ReportStateBadge state={r.state} />
            </span>
        </li>
    );
}

export function StatusReportsView({ project, viewerId, canWrite, back }: { project: StatusReportsProject; viewerId: string; /** Asked on the server; false in an archived project. */ canWrite: boolean; back?: { smart: true } }) {
    const t = useTranslations('modules.pm.statusReports');
    const toast = useToast();
    // A guest reads the reports that were filed, and nothing of how they come to be (8.4g).
    const guest = useIsGuest();
    const { data, error, isLoading } = useStatusReportDefinitions(project.id);
    const list = useStatusReportList(project.id);
    const writes = useDefinitionWrites(project.id);
    const [dialog, setDialog] = useState<{ kind: 'create' } | { kind: 'edit' | 'start'; definition: StatusReportDefinitionData } | null>(null);
    const live = data?.definitions.filter((d) => !d.archived) ?? [];
    const archived = data?.definitions.filter((d) => d.archived) ?? [];

    const setArchived = async (d: StatusReportDefinitionData, to: boolean) => {
        try {
            await writes.setArchived(d, to);
            toast.success(to ? t('definitions.archived', { name: d.name }) : t('definitions.restored', { name: d.name }));
        } catch (err) {
            toast.error(reportRefusal(err, t('failed')));
        }
    };
    const loadMore = () => list.loadMore().catch(() => toast.error(t('loadFailed')));
    const cards = (definitions: StatusReportDefinitionData[]) => (
        <div className="grid grid-cols-1 items-start gap-default lg:grid-cols-2">
            {definitions.map((d) => (
                <DefinitionCard
                    key={d.id}
                    definition={d}
                    canWrite={canWrite}
                    sending={data?.sending ?? false}
                    onStart={() => setDialog({ kind: 'start', definition: d })}
                    onEdit={() => setDialog({ kind: 'edit', definition: d })}
                    onArchive={(to) => void setArchived(d, to)}
                />
            ))}
        </div>
    );
    const create = <Button id="pm-new-status-report" variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('definitions.create')} onClick={() => setDialog({ kind: 'create' })} />;

    return (
        <DashboardLayout
            header={{ title: t('title'), description: <ProjectName isPrivate={project.isPrivate}>{t('description', { project: project.name })}</ProjectName>, ...(back ? { back } : {}), ...(canWrite ? { actions: create } : {}) }}
            data-testid="pm-status-reports-page"
        >
            {!canWrite && !guest && (project.archived ? <p className="text-sm text-content-muted">{t('archivedProject')}</p> : <WhoMayChange>{t('readOnly')}</WhoMayChange>)}
            {(error || list.error) && (
                <p role="alert" className="text-sm text-content-error">
                    {t('loadFailed')}
                </p>
            )}
            {(isLoading || list.isLoading) && (
                <p role="status" className="text-sm text-content-muted">
                    {t('loading')}
                </p>
            )}
            {data && (
                <section aria-labelledby="pm-status-report-definitions" className="space-y-default">
                    <Heading level={2} id="pm-status-report-definitions">
                        {t('definitions.heading')}
                    </Heading>
                    {live.length > 0 ? cards(live) : canWrite ? <InlineEmptyState title={t('definitions.empty.title')} description={t('definitions.empty.description')} /> : <p className="text-sm text-content-muted">{t('definitions.emptyReadOnly')}</p>}
                    {archived.length > 0 && (
                        <details className="space-y-default">
                            <summary className="cursor-pointer text-sm text-content-muted">{t('definitions.archivedList', { count: archived.length })}</summary>
                            <div className="pt-tight">{cards(archived)}</div>
                        </details>
                    )}
                </section>
            )}
            {!list.isLoading && !list.error && (list.reports.length > 0 || live.length > 0 || guest) && (
                <section aria-labelledby="pm-status-report-list" className="space-y-tight">
                    <Heading level={2} id="pm-status-report-list">
                        {t('list.heading')}
                    </Heading>
                    {list.reports.length === 0 ? (
                        <p className="text-sm text-content-muted">{t(guest ? 'list.noneFiled' : 'list.empty')}</p>
                    ) : (
                        <ul>
                            {list.reports.map((r) => (
                                <ReportRow key={r.id} projectKey={project.key} report={r} clock={list.clock} />
                            ))}
                        </ul>
                    )}
                    {list.nextCursor && <Button variant="secondary" text={t('list.loadMore')} onClick={() => void loadMore()} />}
                </section>
            )}
            {(dialog?.kind === 'create' || dialog?.kind === 'edit') && (
                <DefinitionDialog projectId={project.id} viewerId={viewerId} sending={data?.sending ?? false} definition={dialog.kind === 'edit' ? dialog.definition : undefined} onClose={() => setDialog(null)} />
            )}
            {dialog?.kind === 'start' && data && <StartDraftDialog project={project} definition={dialog.definition} today={data.today} onClose={() => setDialog(null)} />}
        </DashboardLayout>
    );
}
