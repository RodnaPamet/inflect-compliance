'use client';

/**
 * A proposed change of a project's dates as the person who decides it reads it
 * (Islestone module 7.5b): what was asked for, which of that cannot be met and
 * what stands in its way, each item's dates now and with the change and why it
 * moves, what stays although the change reaches it, and what becomes of the
 * milestones and of the project's end.
 *
 * Everything that would be written is on the page: no list of new dates folds
 * away or ends in "and more". Of a work item this reader may not see it says that
 * there is one, and nothing else: the server sent no more. Titles are people's
 * text, so they are plain text and never markup.
 */
import { useTranslations } from 'next-intl';
import { Fragment, useId, type ReactNode } from 'react';

import { InlineNotice } from '@/components/ui/inline-notice';
import { StatusBadge } from '@/components/ui/status-badge';
import type { ChangedItem, ScheduleChangeShownTo } from '@/lib/pm/schedule-change/types';
import { formatDate, formatDateRange } from '@inflect/ui/lib/format-date';

import { ItemLink } from '../status/StatusParts';

const SMALL_HEADING = 'block text-xs font-medium text-content-subtle';
const NOTE = 'wrap-anywhere text-xs text-content-muted';

type Move = NonNullable<ScheduleChangeShownTo['moves'][number]>;
type Unmet = ScheduleChangeShownTo['unmet'][number];
type Dates = Move['from'];

/** Where a sentence of the catalogue has a work item: Unicode's own mark for an object that stands in a text. */
const SLOT = '\uFFFC';

/** A sentence with the work item in its place, whose key stays in one piece on a narrow screen. */
function Sentence({ text, item }: { text: string; item?: ChangedItem | null }) {
    const tSentence = useTranslations('modules.pm.scheduleChange');
    const parts = text.split(SLOT);
    return parts.map((part, at) => (
        <Fragment key={at}>
            {at > 0 &&
                (item ? (
                    <>
                        <span className="whitespace-nowrap">{item.key}</span> {item.title}
                    </>
                ) : (
                    tSentence(at === 1 && !parts[0] ? 'unseenLine' : 'unseenItem')
                ))}
            {part}
        </Fragment>
    ));
}

export function ScheduleChangePreview({ change }: { change: ScheduleChangeShownTo }) {
    const tChange = useTranslations('modules.pm.scheduleChange');
    const tMore = useTranslations('modules.pm.projectStatus');
    const { constraints, moves, unmet, stays, milestones, finish } = change;
    return (
        <section aria-label={tChange('label')} data-testid="pm-schedule-change" className="space-y-default rounded border border-border-subtle p-3">
            <p className="wrap-anywhere text-sm text-content-default">{tChange('inProject', { project: change.project.name, date: formatDate(change.asOf) })}</p>
            <Part heading={tChange('asked')} testId="pm-schedule-asked">
                {constraints.map((c, at) => (
                    <li key={at} className="space-y-1">
                        <Item item={c && c.workItem} />
                        {c && <p className={NOTE}>{tChange(`constraint.${c.kind}`, { date: c.date ? formatDate(c.date) : '' })}</p>}
                    </li>
                ))}
            </Part>
            {unmet.length > 0 && (
                <InlineNotice variant="warning" title={tChange('unmet.heading')} data-testid="pm-schedule-unmet">
                    <ul className="space-y-tight">
                        {unmet.map((u, at) => (
                            <li key={at} className="wrap-anywhere">
                                <Missed unmet={u} change={change} />
                            </li>
                        ))}
                    </ul>
                </InlineNotice>
            )}
            <Part heading={tChange('moves', { count: moves.length })} testId="pm-schedule-moves">
                {moves.map((m, at) => (
                    <li key={at} className="space-y-1">
                        <Item item={m && m.workItem} />
                        {m && (
                            <>
                                <dl className="grid grid-cols-[auto_1fr] gap-x-default text-sm">
                                    <dt className="text-content-muted">{tChange('now')}</dt>
                                    <dd className="tabular-nums text-content-muted">
                                        <Span dates={m.from} />
                                    </dd>
                                    <dt className="text-content-muted">{tChange('then')}</dt>
                                    <dd className="font-medium tabular-nums text-content-default">
                                        <Span dates={m.to} />
                                    </dd>
                                </dl>
                                <p className={NOTE}>
                                    <Because move={m} change={change} />
                                </p>
                            </>
                        )}
                    </li>
                ))}
            </Part>
            {stays.items.length > 0 && (
                <Part heading={tChange('stays.heading')} about={tChange('stays.about')} testId="pm-schedule-stays" after={stays.more > 0 && <p className={NOTE}>{tMore('more', { count: stays.more })}</p>}>
                    {stays.items.map((s, at) => (
                        <li key={at} className="space-y-1">
                            <Item item={s && s.workItem} />
                            {s && <p className={NOTE}>{tChange(`stays.${s.why}`)}</p>}
                        </li>
                    ))}
                </Part>
            )}
            <Part heading={tChange('ends.heading')} testId="pm-schedule-ends">
                {milestones.map((m) => (
                    <Ending key={m.id} name={m.name} of={m} />
                ))}
                <Ending name={tChange('ends.project')} of={finish} />
            </Part>
            <p className="text-xs text-content-muted">{tChange('approving')}</p>
        </section>
    );
}

function Part({ heading, about, testId, after, children }: { heading: string; about?: string; testId: string; after?: ReactNode; children: ReactNode }) {
    const id = useId();
    return (
        <div data-testid={testId} className="space-y-tight">
            <div>
                <p id={id} className={SMALL_HEADING}>
                    {heading}
                </p>
                {about && <p className={NOTE}>{about}</p>}
            </div>
            <ul aria-labelledby={id} className="space-y-default">
                {children}
            </ul>
            {after}
        </div>
    );
}

function Item({ item }: { item: ChangedItem | null }) {
    const tItem = useTranslations('modules.pm.scheduleChange');
    return item ? <ItemLink item={{ workItemId: item.id, key: item.key, title: item.title }} /> : <p className="text-sm text-content-muted">{tItem('unseenLine')}</p>;
}

/** An item's dates: both, or the one it has. */
function Span({ dates: { startDate, dueDate } }: { dates: Dates }) {
    const tSpan = useTranslations('modules.pm.scheduleChange');
    if (startDate && dueDate) return formatDateRange(startDate, dueDate);
    return startDate ? tSpan('starts', { date: formatDate(startDate) }) : tSpan('due', { date: formatDate(dueDate) });
}

function Because({ move: { workItem, because }, change }: { move: Move; change: ScheduleChangeShownTo }) {
    const tCause = useTranslations('modules.pm.scheduleChange.because');
    if (because.kind === 'AFTER') return <Sentence text={tCause('after', { item: SLOT })} item={because.workItem} />;
    const asked = change.constraints[because.constraint];
    if (!asked) return tCause('unseen');
    const values = { item: SLOT, date: asked.date ? formatDate(asked.date) : '' };
    if (because.kind === 'FOR') return <Sentence text={tCause(asked.kind === 'FIXED' ? 'for.FIXED' : 'for.FINISH_BY', values)} item={asked.workItem} />;
    const kind = asked.kind === 'NOT_BEFORE' ? 'NOT_BEFORE' : 'FINISH_BY';
    // What is asked of a parent is asked of each of its sub-items.
    return asked.workItem.id === workItem.id ? tCause(`own.${kind}`, values) : <Sentence text={tCause(`parent.${kind}`, values)} item={asked.workItem} />;
}

function Missed({ unmet, change }: { unmet: Unmet; change: ScheduleChangeShownTo }) {
    const tMissed = useTranslations('modules.pm.scheduleChange.unmet');
    const asked = unmet && change.constraints[unmet.constraint];
    if (!asked) return tMissed('unseen');
    const text = tMissed(asked.kind, { item: SLOT, date: asked.date ? formatDate(asked.date) : '', day: formatDate(unmet.day) });
    return (
        <>
            <Sentence text={text} item={unmet.workItem} /> <Hold unmet={unmet} change={change} />
        </>
    );
}

/** What holds a constraint that cannot be met. */
function Hold({ unmet: { workItem, hold }, change }: { unmet: NonNullable<Unmet>; change: ScheduleChangeShownTo }) {
    const tHold = useTranslations('modules.pm.scheduleChange.hold');
    if (hold.kind === 'CONSTRAINT') {
        const other = change.constraints[hold.constraint];
        if (!other) return tHold('unseen');
        return <Sentence text={tHold(`asked.${other.kind}`, { item: SLOT, date: other.date ? formatDate(other.date) : '' })} item={other.workItem} />;
    }
    if (hold.kind === 'TODAY' && hold.workItem?.id === workItem.id) return tHold('today');
    return <Sentence text={tHold(hold.kind, { item: SLOT })} item={hold.workItem} />;
}

/** The last day of a milestone, or of the project, now and with the change, against its due date. */
function Ending({ name, of: { dueDate, before, after } }: { name: string; of: { dueDate: string | null; before: string | null; after: string | null } }) {
    const tEnds = useTranslations('modules.pm.scheduleChange.ends');
    const late = (day: string | null) => dueDate !== null && day !== null && day > dueDate;
    const on = (day: string | null) => (day === null ? tEnds('undated') : formatDate(day));
    return (
        <li className="space-y-1">
            <p className="flex flex-wrap items-center gap-x-tight gap-y-1 text-sm text-content-default">
                <span className="wrap-anywhere font-medium">{name}</span>
                {late(after) && <StatusBadge variant="warning" icon={null}>{tEnds(late(before) ? 'stillLate' : 'late')}</StatusBadge>}
                {late(before) && !late(after) && <StatusBadge variant="success" icon={null}>{tEnds('inTime')}</StatusBadge>}
            </p>
            <p className={NOTE}>
                {before === after ? tEnds('same', { day: on(after) }) : tEnds('moves', { before: on(before), after: on(after) })}
                {dueDate && ` ${tEnds('due', { date: formatDate(dueDate) })}`}
            </p>
        </li>
    );
}
