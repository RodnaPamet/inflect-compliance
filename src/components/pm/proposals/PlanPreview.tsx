'use client';

/**
 * A proposed plan as the person who decides it reads it (Islestone module 7.1a):
 * what it comes to, what speaks against it, what the agent took for granted and
 * asks, then every item as a numbered tree under its milestone, with its dates,
 * its estimate and what it comes after.
 *
 * Everything is on the page: nothing folds away, no description is cut, and no
 * list ends in "and more", because approving makes all of it. Every text of the
 * plan is an agent's, so it is plain text and never markup.
 */
import { useTranslations } from 'next-intl';
import { useId, useMemo, type ReactNode } from 'react';

import { EstimateText } from '@/components/pm/work-items/fields/EstimateInput';
import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import { planEstimate, planNumbers, planSections, type PlanNode, type PlanSection } from '@/lib/pm/plan/outline';
import type { PlanShownTo } from '@/lib/pm/plan/types';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

const SMALL_HEADING = 'block text-xs font-medium text-content-subtle';
const TEXT = 'whitespace-pre-wrap wrap-anywhere text-sm text-content-default';

export function PlanPreview({ plan }: { plan: PlanShownTo }) {
    const tPlan = useTranslations('modules.pm.planProposal');
    const sections = useMemo(() => planSections(plan), [plan]);
    const numbers = useMemo(() => planNumbers(plan.items), [plan]);
    const total = planEstimate(plan.items);
    const wished = plan.wishedStart ? tPlan('wishedStart', { date: formatDate(plan.wishedStart) }) : plan.wishedFinish ? tPlan('wishedFinish', { date: formatDate(plan.wishedFinish) }) : null;
    return (
        <section aria-label={tPlan('label')} data-testid="pm-plan" className="space-y-default rounded border border-border-subtle p-3">
            <div className="space-y-1">
                <p className={`${TEXT} font-medium`}>{plan.title}</p>
                <p className="wrap-anywhere text-xs text-content-muted">
                    {tPlan('inProject', { project: plan.project.name })} {wished}
                </p>
            </div>
            <dl data-testid="pm-plan-figures" className="grid grid-cols-2 gap-tight sm:grid-cols-3">
                <Figure label={tPlan('figures.items')}>{plan.items.length}</Figure>
                {plan.milestones.length > 0 && <Figure label={tPlan('figures.milestones')}>{plan.milestones.length}</Figure>}
                {total !== null && (
                    <Figure label={tPlan('figures.estimate')}>
                        <EstimateText unit={plan.estimateUnit} value={total} />
                    </Figure>
                )}
                <Figure label={tPlan('figures.starts')}>{formatDate(plan.startDate)}</Figure>
                <Figure label={tPlan('figures.finishes')}>{formatDate(plan.finishDate)}</Figure>
            </dl>
            {plan.warnings.length > 0 && (
                <InlineNotice variant="warning">
                    <ul className="space-y-1">
                        {plan.warnings.map((w) => (
                            <li key={`${w.code}-${w.milestone}`}>
                                {tPlan(`warnings.${w.code}`, {
                                    date: formatDate(w.date),
                                    items: w.items.map((at) => numbers[at]).join(', '),
                                    milestone: w.milestone === null ? '' : plan.milestones[w.milestone]!.name,
                                })}
                            </li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
            <Notes heading={tPlan('openQuestions')} notes={plan.openQuestions} />
            <Notes heading={tPlan('assumptions')} notes={plan.assumptions} />
            <div className="space-y-default">
                {sections.map((section, at) => (
                    <Milestone key={at} section={section} plan={plan} numbers={numbers} />
                ))}
            </div>
            <Notes heading={tPlan('reliedOn')} notes={plan.reliedOn.map((w) => (w ? `${w.key} ${w.title}` : tPlan('unseenItem')))} />
            <p className="text-xs text-content-muted">{tPlan('approving')}</p>
        </section>
    );
}

function Figure({ label, children }: { label: string; children: ReactNode }) {
    return (
        <div className="min-w-0">
            <dt className="text-xs text-content-muted">{label}</dt>
            <dd className="text-sm font-medium tabular-nums text-content-default">{children}</dd>
        </div>
    );
}

function Notes({ heading, notes }: { heading: string; notes: readonly string[] }) {
    const id = useId();
    if (notes.length === 0) return null;
    return (
        <div className="space-y-1">
            <p id={id} className={SMALL_HEADING}>
                {heading}
            </p>
            <ul aria-labelledby={id} className="list-disc space-y-1 pl-5">
                {notes.map((note, at) => (
                    <li key={at} className={TEXT}>
                        {note}
                    </li>
                ))}
            </ul>
        </div>
    );
}

/** One milestone and the items that aim at it; the last section is of those that aim at none. */
function Milestone({ section, plan, numbers }: { section: PlanSection; plan: PlanShownTo; numbers: readonly string[] }) {
    const tMilestone = useTranslations('modules.pm.planProposal');
    const id = useId();
    const { milestone, roots } = section;
    // A plan without milestones is one list, and needs no heading that says so.
    const headed = plan.milestones.length > 0;
    return (
        <div className="space-y-tight">
            {headed && (
                <div className="flex flex-wrap items-baseline gap-x-default gap-y-1 border-b border-border-subtle pb-1">
                    <p id={id} className={`${TEXT} font-medium`}>
                        {milestone ? milestone.name : tMilestone('withoutMilestone')}
                    </p>
                    {milestone?.dueDate && <span className="text-xs text-content-muted">{tMilestone('milestoneDue', { date: formatDate(milestone.dueDate) })}</span>}
                    {milestone?.existingId && <StatusBadge variant="neutral" icon={null}>{tMilestone('alreadyThere')}</StatusBadge>}
                </div>
            )}
            <Items nodes={roots} plan={plan} numbers={numbers} labelledBy={headed ? id : undefined} />
        </div>
    );
}

function Items({ nodes, plan, numbers, labelledBy }: { nodes: readonly PlanNode[]; plan: PlanShownTo; numbers: readonly string[]; labelledBy?: string }) {
    return (
        <ol aria-labelledby={labelledBy} className="space-y-default">
            {nodes.map((node) => (
                <li key={node.at} data-testid={`pm-plan-item-${node.number}`} className="space-y-default">
                    <Item node={node} plan={plan} numbers={numbers} />
                    {node.children.length > 0 && (
                        <div className="border-l border-border-subtle pl-3">
                            <Items nodes={node.children} plan={plan} numbers={numbers} />
                        </div>
                    )}
                </li>
            ))}
        </ol>
    );
}

function Item({ node: { number, item }, plan, numbers }: { node: PlanNode; plan: PlanShownTo; numbers: readonly string[] }) {
    const tItem = useTranslations('modules.pm.planProposal');
    return (
        <div className="space-y-1">
            <p className={TEXT}>
                <span className="tabular-nums text-content-muted">{number}</span> <span className="font-medium">{item.title}</span>
            </p>
            <p className="flex flex-wrap items-center gap-x-tight gap-y-1 text-xs text-content-muted">
                <StatusBadge variant="neutral" icon={null}>{item.type.name}</StatusBadge>
                <span className="tabular-nums">{formatDateRange(item.startDate, item.dueDate)}</span>
                {item.days !== null && <span>{tItem('days', { days: item.days })}</span>}
                {item.estimate !== null && (
                    <span>
                        <EstimateText unit={plan.estimateUnit} value={item.estimate} />
                    </span>
                )}
                {item.labels.map((label) => (
                    <StatusBadge key={label.id} variant="info" icon={null}>
                        {label.name}
                    </StatusBadge>
                ))}
            </p>
            {item.waitsFor.length > 0 && (
                <p className="wrap-anywhere text-xs text-content-muted">{tItem('after', { items: item.waitsFor.map((at) => `${numbers[at]} ${plan.items[at]!.title}`).join('; ') })}</p>
            )}
            {item.description && <p className={TEXT}>{item.description}</p>}
        </div>
    );
}
