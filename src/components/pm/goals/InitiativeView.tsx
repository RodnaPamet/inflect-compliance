'use client';

/**
 * An initiative's page (Islestone module A16d; Islestone's
 * `components/goals/InitiativeView.tsx`, sub-phase 3.2b, same licensor; its
 * owner decisions 205, 207, 212, 214 and 221): its goal breadcrumb, status and
 * health shown with their names, due date and lead, the health control and its
 * history, its progress, the forecast of its open items (A23c), and a projects table (project, team, due date,
 * progress, "Late", late milestones, archived projects greyed). "Add project"
 * links an existing project (`pm_projects.edit`, through the project's own
 * route) or opens the module's one project create dialog with the initiative
 * chosen; taking a project off goes through the undo toast. Its slice of the
 * roadmap (A16e, `RoadmapView` with the initiative fixed, archived projects
 * shown) sits under the projects table, whose "Planned dates" column reads the
 * same answer. Every write follows the server's affordances.
 */
import { Plus } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useCallback, useMemo, useState } from 'react';
import { useSWRConfig } from 'swr';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { ForecastSection } from '@/components/pm/analytics/forecast';
import { ProjectName, useProjectLabel } from '@/components/pm/projects/access/PrivateMark';
import { ProjectCreateDialog } from '@/components/pm/settings/ProjectCreateDialog';
import { SettingsFormModal } from '@/components/pm/settings/SettingsFormModal';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { Combobox, type ComboboxOption } from '@/components/ui/combobox';
import { FormField } from '@/components/ui/form-field';
import { useToast } from '@/components/ui/hooks';
import { Skeleton } from '@/components/ui/skeleton';
import { DataTable, createColumns } from '@/components/ui/table';
import { TableTitleCell } from '@/components/ui/table-title-cell';
import { TextLink } from '@/components/ui/text-link';
import { ROADMAP_PAGES } from '@/lib/pm/goals/paths';
import type { RoadmapFilters } from '@/lib/pm/goals/roadmap';
import type { InitiativeDetail, InitiativeProjectRow, LinkableProject, RoadmapAffordances, ViewGoal } from '@/lib/pm/goals/types';
import { useTenantApiUrl, useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { InitiativeDialog } from './GoalDialogs';
import { HealthControl, HealthHistory, ProgressCell, StatusAndHealth } from './goal-parts';
import { GOAL_PATHS, goalRefusal, useGoalWrites, useInitiativeDetail } from './use-goals';
import { useRoadmap } from './use-roadmap';

// Loaded where the page offers the roadmap (A16e).
const RoadmapView = dynamic(() => import('./RoadmapView').then((m) => m.RoadmapView), { ssr: false, loading: () => <Skeleton className="h-96 w-full" /> });

function LinkProjectDialog({
    open,
    onOpenChange,
    initiative,
    projects,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    initiative: { id: string; name: string };
    /** Visible projects not already in this initiative (the server's list). */
    projects: readonly LinkableProject[];
}) {
    const tLink = useTranslations('modules.pm.initiatives');
    const tLinkRoadmap = useTranslations('modules.pm.roadmap');
    const toast = useToast();
    const writes = useGoalWrites();
    const [projectId, setProjectId] = useState('');
    const [wasOpen, setWasOpen] = useState(open);
    if (open !== wasOpen) {
        setWasOpen(open);
        if (open) setProjectId('');
    }
    const labelOf = useProjectLabel();
    const options: ComboboxOption[] = projects.map((p) => ({ value: p.id, label: labelOf(p.archived ? { ...p, keyPrefix: `${p.keyPrefix}, ${tLink('detail.projectArchived')}` } : p) }));
    const submit = async (): Promise<string | null> => {
        const chosen = projects.find((p) => p.id === projectId);
        if (!chosen) return tLink('detail.linkProject');
        try {
            await writes.linkProject(chosen.id, initiative.id);
            toast.success(tLink('detail.linked', { project: chosen.name }));
            return null;
        } catch (err) {
            return goalRefusal(err, tLinkRoadmap('failed'));
        }
    };
    return (
        <SettingsFormModal
            open={open}
            onOpenChange={onOpenChange}
            title={tLink('detail.linkTitle', { name: initiative.name })}
            description={tLink('detail.linkHint')}
            submitLabel={tLink('detail.linkSubmit')}
            submitDisabled={!projectId}
            onSubmit={submit}
        >
            {options.length === 0 ? (
                <p className="text-sm text-content-muted">{tLink('detail.linkNone')}</p>
            ) : (
                <FormField label={tLink('detail.linkProject')} required>
                    <Combobox id="pm-initiative-link-project-input" selected={options.find((o) => o.value === projectId) ?? null} setSelected={(o) => o && setProjectId(o.value)} options={options} caret />
                </FormField>
            )}
        </SettingsFormModal>
    );
}

export function InitiativeView({
    initialDetail,
    goalOptions,
    projects,
    teams,
    affordances,
    teamsHref,
    forecast = false,
    back,
}: {
    initialDetail: InitiativeDetail;
    goalOptions: ViewGoal[];
    /** The workspace's visible projects (to link one). */
    projects: LinkableProject[];
    teams: Array<{ id: string; name: string }>;
    affordances: RoadmapAffordances;
    /** The module's Teams settings, for a holder of `pm_admin.view` (asked on the server). */
    teamsHref?: string;
    /** The forecast of the initiative's open items (A23c; `mayViewAnalytics`, asked on the server). */
    forecast?: boolean;
    /** The page's back affordance: where the reader came from, else the initiatives. */
    back?: { smart: true };
}) {
    const t = useTranslations('modules.pm.initiatives');
    const tRoadmap = useTranslations('modules.pm.roadmap');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const apiUrl = useTenantApiUrl();
    const { mutate } = useSWRConfig();
    const { byId: members } = useMembers();
    const writes = useGoalWrites();
    const { data } = useInitiativeDetail(initialDetail.initiative.id, initialDetail);
    const detail = data ?? initialDetail;
    const initiative = detail.initiative;
    const [editing, setEditing] = useState(false);
    const [linking, setLinking] = useState(false);
    const [creatingProject, setCreatingProject] = useState(false);
    const editable = affordances.manage && !initiative.archived;
    const finished = initiative.status === 'COMPLETED' || initiative.status === 'CANCELLED';
    const teamName = useMemo(() => new Map(teams.map((x) => [x.id, x.name])), [teams]);
    const linkable = useMemo(() => {
        const mine = new Set(detail.projects.map((p) => p.id));
        return projects.filter((p) => !mine.has(p.id));
    }, [detail.projects, projects]);
    const detailUrl = apiUrl(GOAL_PATHS.initiative(initiative.id));
    const breadcrumbs = useMemo(
        () => [
            { label: t('title'), href: tenantHref(ROADMAP_PAGES.initiatives) },
            ...detail.goals.map((g) => ({ label: g.title, href: tenantHref(ROADMAP_PAGES.goal(g.id)) })),
            { label: initiative.name },
        ],
        [detail.goals, initiative.name, t, tenantHref],
    );
    const lead = initiative.leadUserId ? memberLabel(members.get(initiative.leadUserId)) : null;

    const unlink = useCallback((row: InitiativeProjectRow) => {
        let before: InitiativeDetail | undefined;
        writes.unlinkProject(row, {
            onLeave: () => {
                void mutate<InitiativeDetail>(
                    detailUrl,
                    (current) => {
                        before = current ?? detail;
                        return before ? { ...before, projects: before.projects.filter((p) => p.id !== row.id) } : before;
                    },
                    { revalidate: false },
                );
            },
            onUndo: () => {
                void mutate<InitiativeDetail>(detailUrl, () => before, { revalidate: false });
            },
        });
    }, [detail, detailUrl, mutate, writes]);

    // The projects' planned dates come from the roadmap's answer, the one the chart draws.
    const sliceFilters = useMemo<RoadmapFilters>(() => ({ initiativeId: initiative.id, archived: 'true' }), [initiative.id]);
    const slice = useRoadmap(sliceFilters, { enabled: affordances.roadmap === true });
    const spans = useMemo(() => new Map((slice.data?.projects ?? []).map((p) => [p.id, p.span])), [slice.data]);

    const columns = useMemo(
        () =>
            createColumns<InitiativeProjectRow>([
                {
                    id: 'project',
                    header: t('detail.col.project'),
                    cell: ({ row }) => (
                        <span className={row.original.archived ? 'text-content-muted' : undefined}>
                            <TableTitleCell href={tenantHref(`/pm/projects/${encodeURIComponent(row.original.keyPrefix)}`)}>
                                <ProjectName isPrivate={row.original.isPrivate}>{row.original.name}</ProjectName>
                            </TableTitleCell>
                            {row.original.archived && <span className="ml-2 text-xs">{t('detail.projectArchived')}</span>}
                        </span>
                    ),
                },
                { id: 'team', header: t('detail.col.team'), cell: ({ row }) => teamName.get(row.original.teamId) ?? '' },
                { id: 'dueDate', header: t('detail.col.dueDate'), cell: ({ row }) => <span className="tabular-nums">{formatDate(row.original.dueDate, '')}</span> },
                ...(affordances.roadmap
                    ? [
                          {
                              id: 'span',
                              header: t('detail.col.span'),
                              cell: ({ row }: { row: { original: InitiativeProjectRow } }) => {
                                  const span = spans.get(row.original.id);
                                  if (span === undefined) return '';
                                  return span ? <span className="tabular-nums">{t('detail.span', { start: formatDate(span.start), end: formatDate(span.end) })}</span> : <span className="text-content-muted">{t('detail.noSpan')}</span>;
                              },
                          },
                      ]
                    : []),
                { id: 'progress', header: t('detail.col.progress'), cell: ({ row }) => <ProgressCell name={row.original.name} summary={{ progress: row.original.progress, late: row.original.late, tooManyProjects: null }} /> },
                { id: 'late', header: t('detail.col.late'), cell: ({ row }) => (row.original.late ? <span className="font-medium text-content-error">{tRoadmap('late')}</span> : '') },
                { id: 'lateMilestones', header: t('detail.col.lateMilestones'), cell: ({ row }) => (row.original.lateMilestones === 0 ? t('detail.noLateMilestones') : t('detail.lateMilestones', { count: row.original.lateMilestones })) },
                {
                    id: 'actions',
                    header: t('detail.col.actions'),
                    cell: ({ row }) =>
                        affordances.linkProject ? (
                            <Button variant="ghost" size="sm" text={t('detail.unlink')} aria-label={t('detail.unlinkNamed', { project: row.original.name })} onClick={() => unlink(row.original)} />
                        ) : null,
                },
            ]),
        [affordances.linkProject, affordances.roadmap, spans, t, tRoadmap, teamName, tenantHref, unlink],
    );

    return (
        <EntityDetailLayout
            back={back}
            breadcrumbs={breadcrumbs}
            title={initiative.name}
            meta={
                <span className="flex flex-wrap items-center gap-tight">
                    <StatusAndHealth status={initiative.status} health={initiative.health} />
                    {initiative.archived && <span className="text-xs text-content-muted">{tRoadmap('archived')}</span>}
                    {initiative.late && <span className="text-xs font-medium text-content-error">{tRoadmap('late')}</span>}
                </span>
            }
            actions={
                affordances.manage ? (
                    <span className="flex flex-wrap gap-tight">
                        {editable && <Button variant="secondary" text={tRoadmap('edit')} onClick={() => setEditing(true)} />}
                        {(finished || initiative.archived) && (
                            <Button
                                variant="secondary"
                                text={initiative.archived ? tRoadmap('unarchive') : tRoadmap('archive')}
                                onClick={() => void writes.setArchived('initiative', initiative.id, !initiative.archived)}
                            />
                        )}
                        <Button
                            variant="secondary"
                            text={tRoadmap('delete')}
                            onClick={() => writes.remove('initiative', initiative.id, { onLeave: () => router.push(tenantHref(ROADMAP_PAGES.initiatives)) })}
                        />
                    </span>
                ) : undefined
            }
        >
            <section aria-labelledby="pm-initiative-overview" className="space-y-default">
                <Heading level={2} id="pm-initiative-overview">{tRoadmap('description')}</Heading>
                <p className="whitespace-pre-wrap text-sm">{initiative.description ?? <span className="text-content-muted">{tRoadmap('noDescription')}</span>}</p>
                <dl className="grid grid-cols-1 gap-default text-sm sm:grid-cols-3">
                    <div>
                        <dt className="text-content-muted">{t('detail.goalLabel')}</dt>
                        <dd>
                            {detail.goal ? (
                                <TextLink href={tenantHref(ROADMAP_PAGES.goal(detail.goal.id))} className="max-w-full wrap-anywhere">
                                    {detail.goal.title}
                                </TextLink>
                            ) : (
                                t('noGoal')
                            )}
                        </dd>
                    </div>
                    <div>
                        <dt className="text-content-muted">{tRoadmap('dueDate')}</dt>
                        <dd className="tabular-nums">{formatDate(initiative.dueDate, tRoadmap('noDueDate'))}</dd>
                    </div>
                    <div>
                        <dt className="text-content-muted">{tRoadmap('lead')}</dt>
                        <dd>{lead ?? tRoadmap('noLead')}</dd>
                    </div>
                </dl>
            </section>

            <section aria-labelledby="pm-initiative-health" className="space-y-default">
                <Heading level={2} id="pm-initiative-health">{tRoadmap('health.label')}</Heading>
                <HealthControl kind="initiative" record={initiative} editable={affordances.setHealth} members={members} />
                <Heading level={3}>{tRoadmap('healthControl.history')}</Heading>
                <HealthHistory entries={detail.healthHistory} members={members} />
            </section>

            <section aria-labelledby="pm-initiative-progress" className="space-y-default">
                <Heading level={2} id="pm-initiative-progress">{t('detail.progressHeading')}</Heading>
                <p className="text-xs text-content-muted">{t('detail.progressHint')}</p>
                <ProgressCell name={initiative.name} summary={initiative} />
            </section>

            {forecast && !initiative.archived && <ForecastSection filters={{ initiativeId: initiative.id }} />}

            <section aria-labelledby="pm-initiative-projects" className="space-y-default">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={2} id="pm-initiative-projects">{t('detail.projects')}</Heading>
                    <span className="flex flex-wrap gap-tight">
                        {affordances.linkProject && !initiative.archived && <Button variant="secondary" icon={<Plus className="size-4" aria-hidden />} text={t('detail.addProject')} onClick={() => setLinking(true)} />}
                        {affordances.createProject && !initiative.archived && (
                            <Button variant="secondary" icon={<Plus className="size-4" aria-hidden />} text={t('detail.createProject')} onClick={() => setCreatingProject(true)} />
                        )}
                    </span>
                </div>
                <DataTable
                    data={detail.projects}
                    columns={columns}
                    getRowId={(r) => r.id}
                    selectionEnabled={false}
                    emptyState={t('detail.projectsEmpty')}
                    data-testid="pm-initiative-projects-table"
                />
            </section>

            {affordances.roadmap && (
                <section aria-labelledby="pm-initiative-roadmap-section" className="space-y-default">
                    <Heading level={2} id="pm-initiative-roadmap-section">{t('detail.roadmap')}</Heading>
                    <div className="md:h-[30rem]">
                        <RoadmapView filters={sliceFilters} idPrefix="pm-initiative-roadmap" labelledBy="pm-initiative-roadmap-section" />
                    </div>
                </section>
            )}

            {editable && <InitiativeDialog open={editing} onOpenChange={setEditing} initiative={initiative} goals={goalOptions} />}
            {affordances.linkProject && <LinkProjectDialog open={linking} onOpenChange={setLinking} initiative={initiative} projects={linkable} />}
            {affordances.createProject && (
                <ProjectCreateDialog
                    open={creatingProject}
                    onOpenChange={setCreatingProject}
                    teamsHref={teamsHref}
                    offerInitiative
                    presetInitiativeId={initiative.id}
                    onCreated={() => void writes.revalidate()}
                />
            )}
        </EntityDetailLayout>
    );
}
