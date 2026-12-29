/**
 * A status report as it reads (Islestone module 7.4b): its sections in order,
 * each with the person's text and what the figures say, as plain strings. The
 * page and the PDF both draw from it, so they cannot say different things.
 *
 * The words are the Status page's own (`modules.pm.projectStatus`) where a list
 * is of the period, and the report's (`modules.pm.statusReports`) where the
 * Status page says "now": a report is read long after it was filed, so what was
 * of one day names that day. A figure nobody knows says why, never zero.
 *
 * Pure and client-safe: the caller passes the words and the dates.
 */
import {
    STATUS_REPORT_NOW_DAYS,
    type StatusReportFacts,
    type StatusReportFigures,
    type StatusReportSectionData,
    type StatusReportSectionKey,
} from './report-types';
import { STATUS_ADDED_HOW, STATUS_CYCLE_TIME_WEEKS, STATUS_LEFT_HOW, type CriticalBlockersSignal, type LongStartedSignal, type StatusItem, type StatusList } from './types';

/** A translator over `modules.pm`. */
export type ReportWords = (key: string, values?: Record<string, string | number>) => string;
/** `YYYY-MM-DD` as the reader's language writes a date. */
export type ReportDate = (ymd: string) => string;

/** One item, what is said of it, and the items named under it. */
export interface ReportLine {
    item: StatusItem;
    note?: string;
    beside?: { label: string; items: StatusItem[]; more: string[] };
}

/** A few sentences and the items they are about. */
export interface ReportBlock {
    title?: string;
    /** How a risk stands; absent for a list. */
    reading?: { state: 'raised' | 'clear' | 'unknown'; label: string };
    says: string[];
    lines: ReportLine[];
    /** How many items the list does not name. */
    more?: string;
}

export interface ReportSection {
    key: StatusReportSectionKey;
    title: string;
    /** How many items the section is about; absent when it counts none or does not know. */
    count?: number;
    text: string | null;
    /** That a model drafted the text (7.4d), in a sentence; absent from a person's own. */
    drafted?: string;
    figures: Array<{ key: keyof StatusReportFigures; label: string; value: string }>;
    blocks: ReportBlock[];
}

const FIGURES = ['openNow', 'done', 'added', 'left', 'slipped', 'blocked'] as const satisfies ReadonlyArray<keyof StatusReportFigures>;
const kinds = <K extends string>(all: readonly K[], byHow: Record<K, number>, say: (how: K, count: number) => string) =>
    all
        .filter((how) => byHow[how] > 0)
        .map((how) => say(how, byHow[how]))
        .join(' · ');

/** Which of a report's texts a model drafted (7.4d), and which model, for the head of the report; null where people wrote them all. `report` reads the keys below `modules.pm.statusReports`. */
export function draftedText(sections: readonly StatusReportSectionData[], report: ReportWords): string | null {
    const by = sections.flatMap((s) => (s.drafted ? [{ title: report(`sections.${s.key}`), model: s.drafted.by }] : []));
    if (by.length === 0) return null;
    return report('report.aiSections', { sections: by.map((s) => s.title).join(', '), models: [...new Set(by.map((s) => s.model))].join(', ') });
}

/** The document of a report's sections. */
export function reportDocument(sections: readonly StatusReportSectionData[], facts: StatusReportFacts, w: ReportWords, date: ReportDate): ReportSection[] {
    const status: ReportWords = (key, values) => w(`projectStatus.${key}`, values);
    const report: ReportWords = (key, values) => w(`statusReports.${key}`, values);
    const asOf = report('report.asOf', { date: date(facts.period.asOf) });
    const tooLate = (key: string) => report(`report.tooLate.${key}`, { date: date(facts.period.asOf), days: STATUS_REPORT_NOW_DAYS });

    function listed<T extends StatusItem>(list: StatusList<T>, says: string[], line: (item: T) => Omit<ReportLine, 'item'>): ReportBlock {
        return {
            says,
            lines: list.items.map((i) => ({ item: { workItemId: i.workItemId, key: i.key, title: i.title }, ...line(i) })),
            ...(list.more > 0 ? { more: status('more', { count: list.more }) } : {}),
        };
    }
    const risk = (key: string, state: 'raised' | 'clear' | 'unknown', block: ReportBlock): ReportBlock => ({
        ...block,
        title: status(`signals.${key}.title`),
        reading: { state, label: status(`signals.state.${state}`) },
    });

    function longStarted(signal: LongStartedSignal | null): ReportBlock {
        if (!signal) return risk('longStarted', 'unknown', { says: [tooLate('longStarted')], lines: [] });
        const { limit, history } = signal;
        const state = signal.raised ? 'raised' : limit === null ? 'unknown' : 'clear';
        const says = [asOf, status(`signals.longStarted.${state}`, { limit: limit ?? 0, measured: history.measured, needed: history.needed, weeks: STATUS_CYCLE_TIME_WEEKS })];
        return risk('longStarted', state, listed(signal.items, says, (i) => ({ note: report('report.started', { date: date(i.startedOn), days: i.age }) })));
    }
    function criticalBlockers(signal: CriticalBlockersSignal | null): ReportBlock {
        if (!signal) return risk('criticalBlockers', 'unknown', { says: [tooLate('criticalBlockers')], lines: [] });
        const state = signal.raised ? 'raised' : signal.schedule === 'KNOWN' ? 'clear' : 'unknown';
        const says = [asOf, status(state === 'unknown' ? `signals.criticalBlockers.unknown.${signal.schedule}` : `signals.criticalBlockers.${state}`)];
        return risk(
            'criticalBlockers',
            state,
            listed(signal.items, says, (i) => ({
                ...(i.lateDays > 0 ? { note: status('signals.criticalBlockers.late', { days: i.lateDays }) } : {}),
                beside: {
                    label: status('signals.criticalBlockers.holdsUp'),
                    items: i.holdsUp,
                    more: i.moreHeldUp > 0 ? [status('signals.criticalBlockers.moreHeldUp', { count: i.moreHeldUp })] : [],
                },
            })),
        );
    }

    const contents: Record<StatusReportSectionKey, () => Partial<Pick<ReportSection, 'count' | 'figures' | 'blocks'>>> = {
        SUMMARY: () => ({}),
        NEXT: () => ({}),
        FIGURES: () => {
            const { figures } = facts;
            if (!figures) return {};
            const unknown = figures.openNow === null || figures.blocked === null;
            return {
                figures: FIGURES.map((key) => ({ key, label: key === 'openNow' || key === 'blocked' ? report(`report.figures.${key}`) : status(`figures.${key}`), value: figures[key] === null ? '–' : String(figures[key]) })),
                blocks: [{ says: [unknown ? tooLate('figures') : report('report.figures.asOf', { date: date(facts.period.asOf) })], lines: [] }],
            };
        },
        DONE: () => {
            const { done } = facts;
            if (!done) return {};
            return { count: done.total, blocks: [listed(done, done.total === 0 ? [status('done.empty')] : [], (i) => ({ note: date(i.on) }))] };
        },
        ADDED: () => {
            const { added } = facts;
            if (!added) return {};
            const says = added.total === 0 ? status('added.empty') : kinds(STATUS_ADDED_HOW, added.byHow, (how, count) => status(`added.count.${how}`, { count }));
            return { count: added.total, blocks: [listed(added, [says], (i) => ({ note: status(`added.on.${i.how}`, { date: date(i.on) }) }))] };
        },
        LEFT: () => {
            const { left } = facts;
            if (!left) return {};
            const says = left.total === 0 ? status('left.empty') : kinds(STATUS_LEFT_HOW, left.byHow, (how, count) => status(`left.count.${how}`, { count }));
            return { count: left.total, blocks: [listed(left, [says], (i) => ({ note: status(`left.on.${i.how}`, { date: date(i.on) }) }))] };
        },
        SLIPPED: () => {
            const { slipped } = facts;
            if (!slipped) return {};
            const { record, undated, earlier } = slipped;
            // Without a record nothing can be said, so nothing is.
            if (record.covers === 'NONE') return { blocks: [{ says: [status('slipped.nothingRecorded')], lines: [] }] };
            const says = [
                ...(record.covers === 'PART' ? [status('slipped.recordedSince', { date: date(record.since) })] : []),
                ...(slipped.total === 0 ? [status('slipped.empty')] : []),
            ];
            return {
                count: slipped.total,
                blocks: [
                    listed(slipped, says, (i) => {
                        const dates = { from: date(i.from), to: date(i.to) };
                        return { note: i.workingDays > 0 ? status('slipped.moved', { ...dates, days: i.workingDays }) : status('slipped.movedDaysOff', dates) };
                    }),
                    ...(undated.total > 0 ? [listed(undated, [status('slipped.undated', { count: undated.total })], (i) => ({ note: status('slipped.wasDue', { date: date(i.from) }) }))] : []),
                    ...(earlier > 0 ? [{ says: [status('slipped.earlier', { count: earlier })], lines: [] }] : []),
                ],
            };
        },
        BLOCKED: () => {
            const { blocked } = facts;
            if (blocked === undefined) return {};
            if (blocked === null) return { blocks: [{ says: [tooLate('blocked')], lines: [] }] };
            const says = [asOf, ...(blocked.total === 0 ? [status('blocked.empty')] : [])];
            return {
                count: blocked.total,
                blocks: [
                    listed(blocked, says, (i) => ({
                        ...(i.dueDate ? { note: status('blocked.due', { date: date(i.dueDate) }) } : {}),
                        beside: {
                            label: status('blocked.by'),
                            items: i.blockers,
                            more: [
                                ...(i.moreBlockers > 0 ? [status('blocked.moreBlockers', { count: i.moreBlockers })] : []),
                                ...(i.hiddenBlockers > 0 ? [report('report.hiddenBlockers', { count: i.hiddenBlockers })] : []),
                            ],
                        },
                    })),
                ],
            };
        },
        RISKS: () => {
            const { risks } = facts;
            if (!risks) return {};
            const { raised, added, done, left } = risks.scopeGrowth;
            const state = raised ? 'raised' : 'clear';
            return {
                blocks: [
                    longStarted(risks.longStarted),
                    criticalBlockers(risks.criticalBlockers),
                    risk('scopeGrowth', state, { says: [status(`signals.scopeGrowth.${state}`, { added, done, left })], lines: [] }),
                ],
            };
        },
    };
    return sections.map(({ key, text, drafted }) => ({ key, title: report(`sections.${key}`), text, ...(drafted ? { drafted: report(drafted.changed ? 'report.aiChanged' : 'report.aiWritten') } : {}), figures: [], blocks: [], ...contents[key]() }));
}
