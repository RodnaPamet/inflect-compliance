/**
 * Why something is late, in sentences (roadmap 7.5a). The panel and the
 * assistant's tool say the same ones: the panel in the reader's language, the
 * tool from the English catalogue, as the analytics tools do (6.4e). The words
 * are `modules.pm.whyLate`; nothing here decides anything. Client-safe.
 */
import { isoWeekday, toEpochDay } from '@/app-layer/domain/pm/schedule/calendar';

import type { WhyItemRef, WhyLate, WhyLink, WhyMissed, WhyNames } from './why-late';

export type WhyWords = (key: string, values?: Record<string, string | number>) => string;

export interface WhyTeller {
    t: WhyWords;
    /** A `YYYY-MM-DD` as the reader sees it. */
    date: (day: string) => string;
}

const named = (i: WhyItemRef): string => i.key;

/** "A, B and 2 more". */
function several({ t }: WhyTeller, names: WhyNames): string {
    const list = names.items.map(named).join(', ');
    return names.more === 0 ? list : t('andMore', { list, count: names.more });
}

/** A Saturday or a Sunday lies in a run of days: a calendar can also have a free Wednesday, which is no weekend. */
function touchesWeekend(from: string, to: string): boolean {
    for (let day = toEpochDay(from); day <= toEpochDay(to); day += 1) if (isoWeekday(day) >= 6) return true;
    return false;
}

const count = (names: WhyNames): number => names.items.length + names.more;

/** Working days after one deadline: a line of its own under the head. */
export function missedLine({ t, date }: WhyTeller, m: WhyMissed): string {
    return t(`missed.${m.deadline}`, { days: m.days, date: date(m.date), name: m.name ?? '' });
}

/** What the answer comes down to, before its deadlines are listed. */
export function headLine(tell: WhyTeller, why: WhyLate): string {
    const { t, date } = tell;
    const finish = why.finishDate === null ? '' : date(why.finishDate);
    switch (why.state) {
        case 'LATE':
        case 'WILL_BE_LATE':
            // A parent that is only still open has no end of its own to name.
            if (why.chain.at(-1)?.reason === 'SUB_ITEMS_DONE') return t(why.of.kind === 'ITEM' ? 'head.stillOpen' : 'head.milestoneStillOpen', { today: date(why.asOf) });
            return t(why.of.kind === 'ITEM' ? 'head.item' : 'head.milestone', { finish });
        case 'HOLDS_UP':
            return t(why.affected!.subItem ? 'head.subItemLate' : 'head.holdsUp', { key: named(why.affected!.item), finish: date(why.affected!.finishDate) });
        case 'ON_TIME':
            return t('head.onTime', { finish });
        case 'NO_DEADLINE':
            return t(why.of.kind === 'ITEM' ? 'head.withoutDeadline' : 'head.milestoneNoDate');
        case 'NO_DATES':
            // A parent's own dates place nothing: its sub-items' do.
            if (why.of.kind === 'ITEM') return t(why.undatedItems > 0 ? 'head.subItemsWithoutDates' : 'head.withoutDates');
            return t('head.milestoneNoDates');
        case 'CLOSED':
            return t(why.of.kind === 'ITEM' ? 'head.closed' : 'head.milestoneClosed');
        case 'CYCLE':
            return t('head.loop', { items: several(tell, why.loop!) });
        case 'TOO_LARGE':
            return t(`head.tooLarge.${why.size!.what}`, { count: why.size!.count, limit: why.size!.limit });
    }
}

/** Why one item of the chain ends when it does, in a few short sentences. */
export function linkLines(tell: WhyTeller, link: WhyLink, asOf: string): string[] {
    const { t, date } = tell;
    const out: string[] = [];
    const waits = link.waitsFor && { key: named(link.waitsFor.item), finish: date(link.waitsFor.finishDate) };
    switch (link.reason) {
        case 'BLOCKED':
            out.push(t('why.blocked', waits!));
            break;
        case 'SUB_ITEM':
            out.push(t('why.subItem', waits!));
            break;
        case 'SUB_ITEMS_DONE':
            out.push(t('why.subItemsDone'));
            break;
        case 'FINISHED':
            out.push(t('why.finished', { finish: date(link.finishDate) }));
            break;
        case 'IN_PROGRESS':
            out.push(t('why.inProgress', { start: date(link.startDate), days: link.workingDays }));
            break;
        case 'OVERRUN':
            out.push(t('why.overrun', { start: date(link.startDate), days: link.workingDays, ended: date(link.lengthEnds!), finish: date(link.finishDate) }));
            break;
        case 'START_DATE':
            out.push(t('why.startDate', { start: date(link.plannedStart!), free: date(link.freeFrom!) }));
            break;
        case 'NOT_STARTED':
            out.push(link.plannedStart !== null && link.plannedStart < asOf ? t('why.notStartedInTime', { planned: date(link.plannedStart), first: date(link.startDate) }) : t('why.notStarted', { first: date(link.startDate) }));
            break;
    }
    if (link.relation) out.push(t('why.relation', { from: named(link.relation.from), to: named(link.relation.to) }));
    if (link.startedLate > 0) out.push(t('why.startedLate', { days: link.startedLate }));
    if (link.gap) {
        const { from, to, weekend, holidays } = link.gap;
        const kind = holidays === 0 ? (touchesWeekend(from, to) ? 'weekend' : 'dayOff') : weekend === 0 ? 'holidays' : 'both';
        out.push(t(`gap.${kind}`, { span: from === to ? date(from) : t('gap.span', { from: date(from), to: date(to) }), holidays }));
    }
    if (count(link.tied) > 0) out.push(t(link.reason === 'SUB_ITEM' ? 'why.tiedSubItems' : 'why.tied', { items: several(tell, link.tied), count: count(link.tied) }));
    if (link.startDateToo) out.push(t('why.startDateToo', { start: date(link.plannedStart!) }));
    if (link.holidaysInside > 0) out.push(t('why.holidaysInside', { count: link.holidaysInside }));
    if (link.workingDays === 0) out.push(t('why.undated'));
    if (count(link.undatedBlockers) > 0) out.push(t('why.undatedBlockers', { items: several(tell, link.undatedBlockers), count: count(link.undatedBlockers) }));
    if (link.hiddenBlockers > 0) out.push(t('why.hidden', { count: link.hiddenBlockers }));
    if (link.item.otherProject) out.push(t('why.otherProject'));
    return out;
}

/** What is said under the chain: what the dates do not know. */
export function noteLines({ t }: WhyTeller, why: WhyLate): string[] {
    const out: string[] = [];
    // Without any date the head has said it already.
    if (why.undatedItems > 0 && why.state !== 'NO_DATES') out.push(t('note.undatedItems', { count: why.undatedItems }));
    // Under a chain the item's own link says it already.
    const told = why.chain.some((l) => why.of.kind === 'ITEM' && l.item.workItemId === why.of.item.workItemId && l.hiddenBlockers > 0);
    if (why.hiddenBlockers > 0 && !told) out.push(t('why.hidden', { count: why.hiddenBlockers }));
    return out;
}
