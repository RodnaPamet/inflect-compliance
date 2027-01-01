/**
 * A launch day in small, its pure half (decision 854's "before the launch"; `launch.mjs`
 * drives the server): what the people do and how often, how long an answer may take with
 * all of them there, and the verdict. No network, no clock and no chance of its own, so
 * `tests/unit/pm/launch-load.test.ts` holds it.
 */
import { summarise } from './lib.mjs';

/**
 * What a person does next, out of a hundred turns: ids of `run.mjs`'s runners, and the kind
 * of wait each is. A guess at an ordinary hour, not a measurement: most of it is a board, a
 * list and opened items, and one turn in nine changes something. Replace it with what the
 * first weeks show.
 */
export const TURNS = [
    { id: 'my-work', of100: 10, kind: 'page' },
    { id: 'board-load', of100: 16, kind: 'page' },
    { id: 'detail-sheet', of100: 22, kind: 'page' },
    { id: 'page-open', of100: 6, kind: 'page' },
    { id: 'list-project', of100: 14, kind: 'read' },
    { id: 'list-workspace-due', of100: 5, kind: 'read' },
    { id: 'list-q', of100: 3, kind: 'read' },
    { id: 'search', of100: 4, kind: 'read' },
    { id: 'inbox', of100: 3, kind: 'read' },
    { id: 'timeline', of100: 2, kind: 'read' },
    { id: 'calendar', of100: 2, kind: 'read' },
    { id: 'time-week', of100: 2, kind: 'read' },
    { id: 'create', of100: 2, kind: 'write' },
    { id: 'edit', of100: 4, kind: 'write' },
    { id: 'move', of100: 3, kind: 'write' },
    { id: 'reorder', of100: 1, kind: 'write' },
    { id: 'time-add', of100: 1, kind: 'write' },
];

/** What happens beside the turns. */
export const BESIDE = [
    { id: 'sign-in', kind: 'sign-in' },
    { id: 'heard-change', kind: 'read' },
];

/**
 * The longest that 95 of 100 waits of a kind may take with everybody there, in ms. Looser
 * than `budgets.json`, which times one person alone: here a request also waits its turn.
 * A sign-in hashes a password, which is slow on purpose.
 */
export const LIMITS = { page: 2_000, read: 1_000, write: 1_000, 'sign-in': 3_000 };

/** The share of answers that must be what was asked for. */
export const ANSWERED = 0.995;

const kindOf = new Map([...TURNS, ...BESIDE].map((t) => [t.id, t.kind]));

/** The turn that falls to `r`, a number in [0, 1). */
export function turnAt(r) {
    let left = r * 100;
    for (const turn of TURNS) {
        left -= turn.of100;
        if (left < 0) return turn.id;
    }
    return TURNS[TURNS.length - 1].id;
}

/** How long a person looks at what they opened, around `mean` seconds: from half of it to one and a half. */
export const thinkMs = (mean, r) => Math.round(mean * 1000 * (0.5 + r));

/** Whose the `i`-th person is: the workspaces are filled in turn, one person of each first. */
export const seatOf = (i, workspaces) => ({ workspace: (i % workspaces) + 1, member: Math.floor(i / workspaces) });

/**
 * The samples `{ id, ok, status, ms, problem }` as one row an id, with its verdict: a row
 * whose answers were too often not what was asked for fails, whatever its time.
 */
export function rowsOf(samples) {
    const byId = new Map();
    for (const s of samples) byId.set(s.id, [...(byId.get(s.id) ?? []), s]);
    return [...byId].map(([id, all]) => {
        const good = all.filter((s) => s.ok);
        const limit = LIMITS[kindOf.get(id)];
        const summary = summarise(good.map((s) => s.ms));
        const bad = {};
        for (const s of all) if (!s.ok) bad[s.problem ?? s.status] = (bad[s.problem ?? s.status] ?? 0) + 1;
        return { id, kind: kindOf.get(id), asked: all.length, answered: good.length, summary, limit, bad, slow: !(summary.p95 !== null && summary.p95 <= limit) };
    });
}

/** Whether the run holds: that every turn was taken, that the answers were right, and that they came in time. */
export function verdictOf(rows, { streams }) {
    const asked = rows.reduce((n, r) => n + r.asked, 0);
    const answered = rows.reduce((n, r) => n + r.answered, 0);
    const problems = [];
    const never = TURNS.filter((t) => !rows.some((r) => r.id === t.id)).map((t) => t.id);
    if (never.length > 0) problems.push(`never asked for: ${never.join(', ')}`);
    if (asked === 0 || answered / asked < ANSWERED) problems.push(`${asked - answered} of ${asked} answers were not what was asked for`);
    if (streams.refused > 0) problems.push(`${streams.refused} open pages could not follow changes`);
    return { wrong: problems, slow: rows.filter((r) => r.slow).map((r) => r.id) };
}

/** The work item a block of the stream says has changed, or null: a heartbeat and the other kinds name none. */
export function changedItem(block) {
    const data = /^data: ?(.*)$/m.exec(block);
    if (!data) return null;
    try {
        const notice = JSON.parse(data[1]);
        return notice.kind === 'workItem' && notice.op === 'upsert' ? notice.id : null;
    } catch {
        return null;
    }
}

const cell = (n) => (n === null || n === undefined ? '—' : String(Math.round(n)));

/** The report: every row beside its limit, the slowest first. */
export function renderLaunch(run) {
    const { rows, verdict } = run;
    const asked = rows.reduce((n, r) => n + r.asked, 0);
    return [
        `### ${run.people} people at once in ${run.workspaces} workspaces`,
        '',
        `${run.minutes} minutes after everybody had arrived, about ${run.think} seconds between two turns of a person. ${asked} answers, ${run.perSecond} turns a second. Processors busy: ${run.cpu} %. Open pages that follow changes: ${run.streams.open}, opened again: ${run.streams.reopened}. ${run.startedAt}.`,
        '',
        '| What they wait for | asked | right | half within | 95 of 100 within | limit | longest | |',
        '|---|---:|---:|---:|---:|---:|---:|---|',
        ...[...rows].sort((a, b) => (b.summary.p95 ?? 0) / b.limit - (a.summary.p95 ?? 0) / a.limit).map((r) => {
            const bad = Object.entries(r.bad).map(([why, n]) => `${why}×${n}`);
            return `| ${r.id} | ${r.asked} | ${r.answered} | ${cell(r.summary.p50)} | ${cell(r.summary.p95)} | ${r.limit} | ${cell(r.summary.max)} | ${[r.slow ? '**slow**' : 'in time', ...bad].join('; ')} |`;
        }),
        '',
        'Times in milliseconds.',
        '',
        verdict.wrong.length > 0 ? `**Not held: ${verdict.wrong.join('; ')}.**` : verdict.slow.length > 0 ? `**Too slow: ${verdict.slow.join(', ')}.**` : 'Held.',
        '',
    ].join('\n');
}
