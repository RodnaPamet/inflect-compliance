'use client';

/**
 * A goal's page (Islestone module A16d; Islestone's
 * `components/goals/GoalView.tsx`, sub-phase 3.2b, same licensor; its owner
 * decisions 205, 207, 211, 212, 214 and 218): its ancestors, title and
 * description, status and health shown with their names, due date and lead,
 * the health control and its history, progress across its subtree and its
 * direct items, the forecast of its open items (A23c), its child goals and initiatives (each with progress, health
 * and dates), the items naming it directly, "Add child goal" (refused past
 * three levels, with the reason) and "Add initiative", Archive (Completed or
 * Cancelled only) and Delete through the undo toast. Every write follows the
 * server's `goalAffordances`.
 */
import { Plus } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { EntityDetailLayout } from '@/components/layout/EntityDetailLayout';
import { ForecastSection } from '@/components/pm/analytics/forecast';
import { AwayBadge } from '@/components/pm/work-items/badges';
import { memberLabel, useMembers } from '@/components/pm/work-items/data/use-work-config';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { ROADMAP_PAGES } from '@/lib/pm/goals/paths';
import type { GoalDetail, GoalSummary, InitiativeSummary, RoadmapAffordances, ViewGoal } from '@/lib/pm/goals/types';
import { useTenantHref } from '@/lib/tenant-context-provider';
import { Heading } from '@inflect/ui/components/ui/typography';
import { formatDate } from '@inflect/ui/lib/format-date';

import { GoalDialog, InitiativeDialog } from './GoalDialogs';
import { HealthControl, HealthHistory, HealthText, ProgressCell, StatusAndHealth } from './goal-parts';
import { useGoalDetail, useGoalWrites } from './use-goals';

function RecordRow({ href, name, record }: { href: string; name: string; record: GoalSummary | InitiativeSummary }) {
    const tRow = useTranslations('modules.pm.roadmap');
    return (
        <li className="flex flex-wrap items-center justify-between gap-default border-t border-border-subtle py-3 first:border-t-0">
            <div className="min-w-0 space-y-1">
                <TextLink href={href} className="max-w-full text-sm wrap-anywhere">
                    {name}
                </TextLink>
                <p className="text-xs text-content-muted">
                    {tRow(`status.${record.status}`)} · <HealthText health={record.health} /> · {record.dueDate ? tRow('dueOn', { date: formatDate(record.dueDate) }) : tRow('noDueDate')}
                    {record.archived && <span className="ml-2">{tRow('archived')}</span>}
                    {record.late && <span className="ml-2 font-medium text-content-error">{tRow('late')}</span>}
                </p>
            </div>
            <ProgressCell name={name} summary={record} />
        </li>
    );
}

export function GoalView({
    initialDetail,
    goalOptions,
    affordances,
    forecast = false,
    back,
}: {
    initialDetail: GoalDetail;
    goalOptions: ViewGoal[];
    affordances: RoadmapAffordances;
    /** The forecast of the goal's open items (A23c; `mayViewAnalytics`, asked on the server). */
    forecast?: boolean;
    /** The page's back affordance: where the reader came from, else the goals. */
    back?: { smart: true };
}) {
    const t = useTranslations('modules.pm.goals');
    const tRoadmap = useTranslations('modules.pm.roadmap');
    const router = useRouter();
    const tenantHref = useTenantHref();
    const { byId: members } = useMembers();
    const writes = useGoalWrites();
    const { data } = useGoalDetail(initialDetail.goal.id, initialDetail);
    const detail = data ?? initialDetail;
    const goal = detail.goal;
    const [editing, setEditing] = useState(false);
    const [addingChild, setAddingChild] = useState(false);
    const [addingInitiative, setAddingInitiative] = useState(false);
    const editable = affordances.manage && !goal.archived;
    const finished = goal.status === 'COMPLETED' || goal.status === 'CANCELLED';
    const breadcrumbs = useMemo(
        () => [
            { label: t('title'), href: tenantHref(ROADMAP_PAGES.goals) },
            ...detail.ancestors.map((a) => ({ label: a.title, href: tenantHref(ROADMAP_PAGES.goal(a.id)) })),
            { label: goal.title },
        ],
        [detail.ancestors, goal.title, t, tenantHref],
    );
    const lead = goal.leadUserId ? memberLabel(members.get(goal.leadUserId)) : null;

    return (
        <EntityDetailLayout
            back={back}
            breadcrumbs={breadcrumbs}
            title={goal.title}
            meta={
                <span className="flex flex-wrap items-center gap-tight">
                    <StatusAndHealth status={goal.status} health={goal.health} />
                    {goal.archived && <span className="text-xs text-content-muted">{tRoadmap('archived')}</span>}
                    {goal.late && <span className="text-xs font-medium text-content-error">{tRoadmap('late')}</span>}
                </span>
            }
            actions={
                affordances.manage ? (
                    <span className="flex flex-wrap gap-tight">
                        {editable && <Button variant="secondary" text={tRoadmap('edit')} onClick={() => setEditing(true)} />}
                        {(finished || goal.archived) && (
                            <Button variant="secondary" text={goal.archived ? tRoadmap('unarchive') : tRoadmap('archive')} onClick={() => void writes.setArchived('goal', goal.id, !goal.archived)} />
                        )}
                        <Button
                            variant="secondary"
                            text={tRoadmap('delete')}
                            onClick={() => writes.remove('goal', goal.id, { onLeave: () => router.push(tenantHref(ROADMAP_PAGES.goals)) })}
                        />
                    </span>
                ) : undefined
            }
        >
            <section aria-labelledby="pm-goal-overview" className="space-y-default">
                <Heading level={2} id="pm-goal-overview">{t('detail.overview')}</Heading>
                <p className="whitespace-pre-wrap text-sm">{goal.description ?? <span className="text-content-muted">{tRoadmap('noDescription')}</span>}</p>
                <dl className="grid grid-cols-1 gap-default text-sm sm:grid-cols-2">
                    <div>
                        <dt className="text-content-muted">{tRoadmap('dueDate')}</dt>
                        <dd className="tabular-nums">{formatDate(goal.dueDate, tRoadmap('noDueDate'))}</dd>
                    </div>
                    <div>
                        <dt className="text-content-muted">{tRoadmap('lead')}</dt>
                        <dd className="flex flex-wrap items-center gap-tight">
                            {lead ?? tRoadmap('noLead')}
                            <AwayBadge away={members.get(goal.leadUserId ?? '')?.away} />
                        </dd>
                    </div>
                </dl>
            </section>

            <section aria-labelledby="pm-goal-health" className="space-y-default">
                <Heading level={2} id="pm-goal-health">{tRoadmap('health.label')}</Heading>
                <HealthControl kind="goal" record={{ ...goal, name: goal.title }} editable={affordances.setHealth} members={members} />
                <Heading level={3}>{tRoadmap('healthControl.history')}</Heading>
                <HealthHistory entries={detail.healthHistory} members={members} />
            </section>

            <section aria-labelledby="pm-goal-progress" className="space-y-default">
                <Heading level={2} id="pm-goal-progress">{t('detail.progressHeading')}</Heading>
                <p className="text-xs text-content-muted">{t('detail.progressHint')}</p>
                <ProgressCell name={goal.title} summary={goal} />
            </section>

            {forecast && !goal.archived && <ForecastSection filters={{ goalId: goal.id }} />}

            <section aria-labelledby="pm-goal-children" className="space-y-default">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={2} id="pm-goal-children">{t('detail.children')}</Heading>
                    {editable && detail.childFits && <Button variant="secondary" icon={<Plus className="size-4" aria-hidden />} text={t('detail.addChild')} onClick={() => setAddingChild(true)} />}
                </div>
                {editable && !detail.childFits && <p className="text-xs text-content-muted">{t('detail.childTooDeep')}</p>}
                {detail.children.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('detail.childrenEmpty')}</p>
                ) : (
                    <ul>
                        {detail.children.map((c) => (
                            <RecordRow key={c.id} href={tenantHref(ROADMAP_PAGES.goal(c.id))} name={c.title} record={c} />
                        ))}
                    </ul>
                )}
            </section>

            <section aria-labelledby="pm-goal-initiatives" className="space-y-default">
                <div className="flex flex-wrap items-center justify-between gap-tight">
                    <Heading level={2} id="pm-goal-initiatives">{t('detail.initiatives')}</Heading>
                    {editable && <Button variant="secondary" icon={<Plus className="size-4" aria-hidden />} text={t('detail.addInitiative')} onClick={() => setAddingInitiative(true)} />}
                </div>
                {detail.initiatives.length === 0 ? (
                    <p className="text-sm text-content-muted">{t('detail.initiativesEmpty')}</p>
                ) : (
                    <ul>
                        {detail.initiatives.map((i) => (
                            <RecordRow key={i.id} href={tenantHref(ROADMAP_PAGES.initiative(i.id))} name={i.name} record={i} />
                        ))}
                    </ul>
                )}
            </section>

            <section aria-labelledby="pm-goal-direct" className="space-y-tight">
                <Heading level={2} id="pm-goal-direct">{t('detail.direct')}</Heading>
                <p className="text-sm">{detail.directItems === 0 ? t('detail.directNone') : t('detail.directCount', { count: detail.directItems })}</p>
                <TextLink href={tenantHref(`/pm/work-items?goalId=${encodeURIComponent(goal.id)}`)} tone="underline" className="text-sm text-content-emphasis">
                    {t('detail.directLink')}
                </TextLink>
            </section>

            {editable && (
                <>
                    <GoalDialog open={editing} onOpenChange={setEditing} goal={goal} goals={goalOptions} />
                    <GoalDialog open={addingChild} onOpenChange={setAddingChild} goals={goalOptions} presetParentId={goal.id} />
                    <InitiativeDialog open={addingInitiative} onOpenChange={setAddingInitiative} goals={goalOptions} presetGoalId={goal.id} />
                </>
            )}
        </EntityDetailLayout>
    );
}
