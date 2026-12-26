'use client';

/**
 * A PM project's milestones (Islestone module A7b; Islestone's
 * `components/milestones/MilestonesView.tsx`, same licensor): each milestone
 * in the project's order with its due date, its progress (done of scope,
 * cancelled items left out) and a "late" mark, linking to the milestone's
 * page. A viewer the server offers `manageMilestones` may create, rename,
 * re-date, move up or down and delete (through the undo toast) while the
 * project is not archived. The list is the server's (`GET
 * /pm/projects/:id/milestones`), read again after every write.
 */
import { useTranslations } from 'next-intl';
import { useMemo, useState } from 'react';

import { Plus } from 'lucide-react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { ProjectName } from '@/components/pm/projects/access/PrivateMark';
import { Heading } from '@inflect/ui/components/ui/typography';
import { Button } from '@/components/ui/button';
import { TextLink } from '@/components/ui/text-link';
import { formatDate } from '@inflect/ui/lib/format-date';
import { percentDone } from '@/app-layer/domain/pm/progress';
import { useTenantHref } from '@/lib/tenant-context-provider';
import type { MilestoneAffordances, MilestoneData } from '@/lib/pm/work-items/types';

import { MilestoneDialog } from './MilestoneDialog';
import { useMilestones, useMilestoneWrites } from './use-milestones';

export function MilestoneProgressBar({ milestone }: { milestone: MilestoneData }) {
    const tBar = useTranslations('modules.pm.milestones');
    const done = percentDone(milestone.progress);
    return (
        <div
            className="h-1.5 w-full overflow-hidden rounded-full bg-bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={done}
            aria-label={tBar('progressAria', { name: milestone.name, percent: done })}
        >
            <div className="h-full bg-content-success" style={{ width: `${done}%` }} />
        </div>
    );
}

function MilestoneRow({
    milestone,
    href,
    editable,
    first,
    last,
    onEdit,
    onUp,
    onDown,
    onDelete,
}: {
    milestone: MilestoneData;
    href: string;
    editable: boolean;
    first: boolean;
    last: boolean;
    onEdit: () => void;
    onUp: () => void;
    onDown: () => void;
    onDelete: () => void;
}) {
    const tRow = useTranslations('modules.pm.milestones');
    const complete = milestone.progress.scope > 0 && milestone.progress.done === milestone.progress.scope;
    return (
        <li className="space-y-tight border-t border-border-subtle py-3 first:border-t-0" data-testid={`pm-milestone-${milestone.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-tight">
                <div className="min-w-0">
                    <TextLink href={href} className="max-w-full text-sm wrap-anywhere">
                        {milestone.name}
                    </TextLink>
                    <p className="text-xs text-content-muted">
                        {milestone.dueDate ? tRow('due', { date: formatDate(milestone.dueDate) }) : tRow('noDueDate')}
                        {milestone.late && <span className="ml-2 font-medium text-content-error">{tRow('late')}</span>}
                        {complete && <span className="ml-2 font-medium text-content-success">{tRow('complete')}</span>}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-tight text-xs text-content-muted">
                    <span>{tRow('progress', { done: milestone.progress.done, scope: milestone.progress.scope })}</span>
                    {editable && (
                        <>
                            <Button variant="ghost" size="sm" text={tRow('moveUp')} aria-label={tRow('moveUpNamed', { name: milestone.name })} disabled={first} onClick={onUp} />
                            <Button variant="ghost" size="sm" text={tRow('moveDown')} aria-label={tRow('moveDownNamed', { name: milestone.name })} disabled={last} onClick={onDown} />
                            <Button variant="ghost" size="sm" text={tRow('rowEdit')} aria-label={tRow('editNamed', { name: milestone.name })} onClick={onEdit} />
                            <Button variant="ghost" size="sm" text={tRow('rowDelete')} aria-label={tRow('deleteNamed', { name: milestone.name })} onClick={onDelete} />
                        </>
                    )}
                </div>
            </div>
            <MilestoneProgressBar milestone={milestone} />
        </li>
    );
}

export function MilestonesView({
    project,
    initialMilestones,
    affordances,
    back,
}: {
    project: { id: string; name: string; keyPrefix: string; isPrivate?: boolean; archived: boolean };
    initialMilestones: MilestoneData[];
    affordances: MilestoneAffordances;
    /** The page's back affordance (milestones go back to their project). */
    back?: { smart: true };
}) {
    const t = useTranslations('modules.pm.milestones');
    const tenantHref = useTenantHref();
    const { data } = useMilestones(project.id, initialMilestones);
    const writes = useMilestoneWrites(project.id);
    const milestones = useMemo(() => data ?? initialMilestones, [data, initialMilestones]);
    const [creating, setCreating] = useState(false);
    const [editing, setEditing] = useState<MilestoneData | null>(null);
    const editable = affordances.manageMilestones && !project.archived;
    const base = `/pm/projects/${encodeURIComponent(project.keyPrefix)}`;

    return (
        <DashboardLayout
            header={{
                title: t('title'),
                description: <ProjectName isPrivate={project.isPrivate}>{t('description', { project: project.name })}</ProjectName>,
                ...(back ? { back } : {}),
                actions: editable ? <Button variant="primary" icon={<Plus className="size-4" aria-hidden />} text={t('new')} onClick={() => setCreating(true)} /> : undefined,
            }}
            data-testid="pm-milestones-page"
        >
            <section aria-labelledby="pm-milestones-list" className="space-y-default">
                <Heading level={2} id="pm-milestones-list">
                    {t('listHeading')}
                </Heading>
                {project.archived && <p className="text-sm text-content-muted">{t('archived')}</p>}
                {milestones.length === 0 ? (
                    <p className="text-sm text-content-muted">
                        {t('empty')}
                        {editable && ` ${t('emptyHint')}`}
                    </p>
                ) : (
                    <ul>
                        {milestones.map((m, i) => (
                            <MilestoneRow
                                key={m.id}
                                milestone={m}
                                href={tenantHref(`${base}/milestones/${encodeURIComponent(m.id)}`)}
                                editable={editable}
                                first={i === 0}
                                last={i === milestones.length - 1}
                                onEdit={() => setEditing(m)}
                                onUp={() => void writes.move(m.id, { beforeId: milestones[i - 1]!.id })}
                                onDown={() => void writes.move(m.id, { afterId: milestones[i + 1]!.id })}
                                onDelete={() => writes.remove(m, milestones)}
                            />
                        ))}
                    </ul>
                )}
            </section>
            {editable && (
                <>
                    <MilestoneDialog open={creating} onOpenChange={setCreating} projectId={project.id} />
                    <MilestoneDialog open={editing !== null} onOpenChange={(o) => !o && setEditing(null)} projectId={project.id} milestone={editing ?? undefined} />
                </>
            )}
        </DashboardLayout>
    );
}
