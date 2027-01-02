/**
 * What a company paper's tasks say about it (Inflect Business P38). Pure: no
 * clock and no I/O, so the page, the exported report, the daily sweep and the
 * tests read one rule.
 *
 * A paper's tasks are found by `Task.createKey`, `company-paper:<paper>:<n>`,
 * where n counts its rounds. Nothing but this feature writes that key, no
 * request can set or change it, and the database keeps it unique in a
 * workspace, so two people finishing or setting up at once open one round.
 */
import { addMonthsClampedUtc } from '@/app-layer/utils/cadence';
import { companyPaper, type CompanyPaperKey } from './catalogue';

export const PAPER_KEY_PREFIX = 'company-paper:';

export function paperCreateKey(paper: CompanyPaperKey, round: number): string {
    return `${PAPER_KEY_PREFIX}${paper}:${round}`;
}

/** The paper and round a task stands for, or null for any other task, or a paper this build does not list. */
export function parsePaperKey(createKey: string | null | undefined): { paper: CompanyPaperKey; round: number } | null {
    const match = /^company-paper:([A-Za-z]+):([1-9]\d{0,5})$/.exec(createKey ?? '');
    const paper = match && companyPaper(match[1]);
    return paper ? { paper: paper.key, round: Number(match[2]) } : null;
}

export type PaperStanding = 'APPLIES' | 'NOT_APPLICABLE';

/** What a paper's task keeps about it in `metadataJson.companyPaper`. */
export interface PaperNote {
    readonly version: string;
    readonly standing: PaperStanding;
    /** Why it does not apply, as a person wrote it. */
    readonly reason: string | null;
    /** The list's own reason: the company has fewer people than the act asks about. */
    readonly belowPeople: number | null;
}

/**
 * The note as stored. Anybody who may edit the task can write its metadata, so
 * one that does not read as this is a paper that APPLIES: an unreadable note
 * never takes a paper off the list.
 */
export function readPaperNote(metadataJson: unknown): PaperNote {
    const raw = (metadataJson as { companyPaper?: unknown } | null)?.companyPaper;
    const note = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const reason = typeof note.reason === 'string' && note.reason.trim() !== '' ? note.reason : null;
    const belowPeople = typeof note.belowPeople === 'number' && Number.isInteger(note.belowPeople) && note.belowPeople > 0 ? note.belowPeople : null;
    const excused = note.standing === 'NOT_APPLICABLE' && (reason !== null || belowPeople !== null);
    return {
        version: typeof note.version === 'string' ? note.version : '',
        standing: excused ? 'NOT_APPLICABLE' : 'APPLIES',
        reason: excused ? reason : null,
        belowPeople: excused ? belowPeople : null,
    };
}

/** A calendar day, `YYYY-MM-DD`. */
type Day = string;

const dayAt = (day: Day): Date => new Date(`${day}T00:00:00.000Z`);
const dayOf = (at: Date): Day => at.toISOString().slice(0, 10);

/** `day` and some days later. */
export function daysAfter(day: Day, days: number): Day {
    const at = dayAt(day);
    at.setUTCDate(at.getUTCDate() + days);
    return dayOf(at);
}

/** `day` and some months later; a month without that day gives its last one. */
export function monthsAfter(day: Day, months: number): Day {
    return dayOf(addMonthsClampedUtc(dayAt(day), months));
}

/** Whole days from `from` to `to`; negative when `to` is earlier. */
export function daysBetween(from: Day, to: Day): number {
    return Math.round((dayAt(to).getTime() - dayAt(from).getTime()) / 86_400_000);
}

/** A due day as a task's due date holds it: as the task form writes a date. */
export const dueAtOf = dayAt;
export const dueDayOf = dayOf;

/** Days ahead a paper counts as due soon. */
export const DUE_SOON_DAYS = 30;

export type PaperState =
    /** Its open task is past its day. A paper that does not apply is OVERDUE too, once its review day has passed. */
    | 'OVERDUE'
    | 'DUE_SOON'
    | 'ON_TIME'
    | 'NOT_APPLICABLE'
    /** Somebody cleared the date, so nothing would ever say it is late. */
    | 'NO_DATE'
    /** The list runs, and nothing is open for this paper: its task was cancelled or deleted. */
    | 'NO_TASK';

export function paperStateOf(open: { dueDay: Day | null; standing: PaperStanding } | null, today: Day): PaperState {
    if (!open) return 'NO_TASK';
    if (open.dueDay === null) return 'NO_DATE';
    const left = daysBetween(today, open.dueDay);
    if (left < 0) return 'OVERDUE';
    if (open.standing === 'NOT_APPLICABLE') return 'NOT_APPLICABLE';
    return left <= DUE_SOON_DAYS ? 'DUE_SOON' : 'ON_TIME';
}

/** What needs somebody first: late, then what nothing would ever say is late, then by its day. */
const STATE_ORDER: Readonly<Record<PaperState, number>> = { OVERDUE: 0, NO_TASK: 1, NO_DATE: 2, DUE_SOON: 3, ON_TIME: 4, NOT_APPLICABLE: 5 };

/** Papers in the order somebody should look at them. */
export function byUrgency(
    a: { state: PaperState; open: { dueOn: string | null } | null },
    b: { state: PaperState; open: { dueOn: string | null } | null },
): number {
    return STATE_ORDER[a.state] - STATE_ORDER[b.state] || (a.open?.dueOn ?? '').localeCompare(b.open?.dueOn ?? '');
}

/**
 * Which overdue notice a paper has reached: the day after it was due, a week
 * after, then every 30 days. Null while it is not overdue. Read as the LATEST
 * step reached, so a day the job missed costs no notice.
 */
export function overdueStep(daysOverdue: number): number | null {
    if (daysOverdue < 1) return null;
    if (daysOverdue < 7) return 1;
    if (daysOverdue < 30) return 7;
    return Math.floor(daysOverdue / 30) * 30;
}
