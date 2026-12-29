/**
 * A proposed change of dates in plain lines (Islestone module 7.5b): what a
 * screen without the drawing falls back to, and what the queue's guard scans,
 * each item's old dates before its new ones. No word of ours is in it, because it
 * is stored in no language: a sign says what was asked (`=` as it is, `≥` not
 * before, `≤` done by), `<` what an item waits for, `→` what becomes of a date,
 * and a dash an item the reader may not see.
 */
import type { ConstraintKind } from '@/app-layer/domain/pm/schedule/solve';

import type { ChangedItem, ScheduleChangeShownTo } from './types';

const SIGNS: Record<ConstraintKind, string> = { FIXED: '=', NOT_BEFORE: '≥', FINISH_BY: '≤' };
const UNSEEN = '—';

const itemName = (w: ChangedItem | null): string => (w ? `${w.key} ${w.title}` : UNSEEN);
const keyOf = (w: ChangedItem | null): string => w?.key ?? UNSEEN;
const span = ({ startDate, dueDate }: { startDate: string | null; dueDate: string | null }): string => [startDate, dueDate].map((d) => d ?? UNSEEN).join(' – ');
const ends = ({ dueDate, before, after }: ScheduleChangeShownTo['finish']): string => `${before ?? UNSEEN} → ${after ?? UNSEEN}${dueDate ? ` (≤ ${dueDate})` : ''}`;
const list = (lines: readonly string[]): string | null => (lines.length > 0 ? lines.join('\n') : null);

export interface ScheduleChangeLines {
    constraints: string;
    moves: string;
    unmet: string | null;
    stays: string | null;
    milestones: string | null;
    finish: string;
}

export function scheduleChangeLines(change: ScheduleChangeShownTo): ScheduleChangeLines {
    const asked = (at: number): string => {
        const c = change.constraints[at];
        return c ? [SIGNS[c.kind], c.date].filter(Boolean).join(' ') : UNSEEN;
    };
    /** A constraint named from the line of another item. */
    const askedOf = (at: number): string => (change.constraints[at] ? `${keyOf(change.constraints[at].workItem)} ${asked(at)}` : UNSEEN);
    return {
        constraints: change.constraints.map((c, at) => (c ? `${itemName(c.workItem)} ${asked(at)}` : UNSEEN)).join('\n'),
        moves: change.moves
            .map((m) => {
                if (!m) return UNSEEN;
                const why = m.because.kind === 'AFTER' ? `< ${keyOf(m.because.workItem)}` : m.because.kind === 'FOR' ? askedOf(m.because.constraint) : asked(m.because.constraint);
                return `${itemName(m.workItem)}: ${span(m.from)} → ${span(m.to)} (${why})`;
            })
            .join('\n'),
        unmet: list(change.unmet.map((u) => (u ? `${askedOf(u.constraint)}: ${itemName(u.workItem)} ${u.day} (${u.hold.kind === 'CONSTRAINT' ? askedOf(u.hold.constraint) : keyOf(u.hold.workItem)})` : UNSEEN))),
        stays: list([...change.stays.items.map((s) => itemName(s && s.workItem)), ...(change.stays.more > 0 ? [`+${change.stays.more}`] : [])]),
        milestones: list(change.milestones.map((m) => `${m.name}: ${ends(m)}`)),
        finish: ends(change.finish),
    };
}
