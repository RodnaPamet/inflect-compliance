'use client';

/**
 * What happened in a project in the period, and what is blocked now, item by
 * item (Islestone module 7.4a). Each list says how many it leaves out, and
 * what slipped says since when due dates are written down.
 */
import { useTranslations } from 'next-intl';

import { STATUS_ADDED_HOW, STATUS_LEFT_HOW, type BlockedStatusItem, type ProjectStatusFacts } from '@/lib/pm/status/types';
import { formatDate } from '@inflect/ui/lib/format-date';

import { ItemLine, ItemLink, Lines, Quiet, StatusSection } from './StatusParts';

export function DoneList({ done }: Pick<ProjectStatusFacts, 'done'>) {
    const tDone = useTranslations('modules.pm.projectStatus.done');
    return (
        <StatusSection title={tDone('title')} count={done.total} testId="pm-status-done">
            {done.total === 0 ? <Quiet>{tDone('empty')}</Quiet> : <Lines list={done}>{(i) => <ItemLine key={i.workItemId} item={i} note={formatDate(i.on)} />}</Lines>}
        </StatusSection>
    );
}

export function AddedList({ added }: Pick<ProjectStatusFacts, 'added'>) {
    const tAdded = useTranslations('modules.pm.projectStatus.added');
    const kinds = STATUS_ADDED_HOW.filter((how) => added.byHow[how] > 0);
    return (
        <StatusSection title={tAdded('title')} count={added.total} about={kinds.length > 0 ? kinds.map((how) => tAdded(`count.${how}`, { count: added.byHow[how] })).join(' · ') : undefined} testId="pm-status-added">
            {added.total === 0 ? (
                <Quiet>{tAdded('empty')}</Quiet>
            ) : (
                <Lines list={added}>{(i) => <ItemLine key={i.workItemId} item={i} note={tAdded(`on.${i.how}`, { date: formatDate(i.on) })} />}</Lines>
            )}
        </StatusSection>
    );
}

export function LeftList({ left }: Pick<ProjectStatusFacts, 'left'>) {
    const tLeft = useTranslations('modules.pm.projectStatus.left');
    const kinds = STATUS_LEFT_HOW.filter((how) => left.byHow[how] > 0);
    return (
        <StatusSection title={tLeft('title')} count={left.total} about={kinds.length > 0 ? kinds.map((how) => tLeft(`count.${how}`, { count: left.byHow[how] })).join(' · ') : undefined} testId="pm-status-left">
            {left.total === 0 ? (
                <Quiet>{tLeft('empty')}</Quiet>
            ) : (
                <Lines list={left}>{(i) => <ItemLine key={i.workItemId} item={i} note={tLeft(`on.${i.how}`, { date: formatDate(i.on) })} />}</Lines>
            )}
        </StatusSection>
    );
}

export function SlippedList({ slipped }: Pick<ProjectStatusFacts, 'slipped'>) {
    const tSlipped = useTranslations('modules.pm.projectStatus.slipped');
    const { record, undated, earlier } = slipped;
    return (
        <StatusSection
            title={tSlipped('title')}
            count={record.covers === 'NONE' ? null : slipped.total}
            about={record.covers === 'PART' ? tSlipped('recordedSince', { date: formatDate(record.since) }) : record.covers === 'NONE' ? tSlipped('nothingRecorded') : undefined}
            testId="pm-status-slipped"
        >
            {/* Without a record nothing can be said, so nothing is. */}
            {slipped.total === 0 && record.covers !== 'NONE' && <Quiet>{tSlipped('empty')}</Quiet>}
            <Lines list={slipped}>
                {(i) => {
                    const dates = { from: formatDate(i.from), to: formatDate(i.to) };
                    return <ItemLine key={i.workItemId} item={i} note={i.workingDays > 0 ? tSlipped('moved', { ...dates, days: i.workingDays }) : tSlipped('movedDaysOff', dates)} />;
                }}
            </Lines>
            {undated.total > 0 && (
                <div className="space-y-tight" data-testid="pm-status-undated">
                    <p className="text-sm text-content-default">{tSlipped('undated', { count: undated.total })}</p>
                    <Lines list={undated} label={tSlipped('undatedList')}>
                        {(i) => <ItemLine key={i.workItemId} item={i} note={tSlipped('wasDue', { date: formatDate(i.from) })} />}
                    </Lines>
                </div>
            )}
            {earlier > 0 && <p className="text-xs text-content-muted">{tSlipped('earlier', { count: earlier })}</p>}
        </StatusSection>
    );
}

function BlockedBy({ item }: { item: BlockedStatusItem }) {
    const tBy = useTranslations('modules.pm.projectStatus.blocked');
    return (
        <div className="text-xs text-content-muted">
            <p>{tBy('by')}</p>
            {item.blockers.length > 0 && (
                <ul className="space-y-tight pl-4" aria-label={tBy('byNamed', { key: item.key })}>
                    {item.blockers.map((b) => (
                        <li key={b.workItemId}>
                            <ItemLink item={b} />
                        </li>
                    ))}
                </ul>
            )}
            {item.moreBlockers > 0 && <p>{tBy('moreBlockers', { count: item.moreBlockers })}</p>}
            {item.hiddenBlockers > 0 && <p>{tBy('hiddenBlockers', { count: item.hiddenBlockers })}</p>}
        </div>
    );
}

export function BlockedList({ blocked, openNow }: Pick<ProjectStatusFacts, 'blocked' | 'openNow'>) {
    const tBlocked = useTranslations('modules.pm.projectStatus.blocked');
    return (
        <StatusSection title={tBlocked('title')} count={blocked.total} about={blocked.total > 0 ? tBlocked('ofOpen', { open: openNow }) : undefined} testId="pm-status-blocked">
            {blocked.total === 0 ? (
                <Quiet>{tBlocked('empty')}</Quiet>
            ) : (
                <Lines list={blocked}>
                    {(i) => (
                        <ItemLine key={i.workItemId} item={i} note={i.dueDate ? tBlocked('due', { date: formatDate(i.dueDate) }) : undefined}>
                            <BlockedBy item={i} />
                        </ItemLine>
                    )}
                </Lines>
            )}
        </StatusSection>
    );
}
