/**
 * The run of a launch day (`scripts/pm-perf/launch.mjs`): what its people do adds up and is
 * something the harness can do, a run that measured nothing or got wrong answers fails, and
 * the seed has an account for each of them. No server and no clock.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { isAbout } from '../../../scripts/pm-seed-scale/draws';
import { memberEmail, moduleRoleOf, SHAPES, workspaceSlugs } from '../../../scripts/pm-seed-scale/shapes';
import { codeOf } from '../../helpers/source-blocks';

const DIR = path.resolve(__dirname, '../../../scripts/pm-perf');
const read = (name: string) => codeOf(readFileSync(path.join(DIR, name), 'utf8'));

/** Evaluate an expression over the ES module, in plain Node, as the command runs it. */
function inLib<T>(expression: string, input: unknown = null): T {
    const script = `import * as lib from ${JSON.stringify(path.join(DIR, 'launch-lib.mjs'))}; const input = ${JSON.stringify(input)}; process.stdout.write(JSON.stringify(${expression}));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    return JSON.parse(r.stdout) as T;
}

interface Turn {
    id: string;
    of100: number;
    kind: string;
}
const { TURNS, BESIDE, LIMITS } = inLib<{ TURNS: Turn[]; BESIDE: Array<{ id: string; kind: string }>; LIMITS: Record<string, number> }>('{ TURNS: lib.TURNS, BESIDE: lib.BESIDE, LIMITS: lib.LIMITS }');
const sample = (id: string, ms: number, over: object = {}) => ({ id, ok: true, status: 200, ms, problem: null, ...over });
const everyTurn = () => TURNS.flatMap(({ id }) => [sample(id, 100), sample(id, 120)]);
const judged = (samples: unknown[], streams = { open: 1, reopened: 0, refused: 0 }) =>
    inLib<{ wrong: string[]; slow: string[] }>('lib.verdictOf(lib.rowsOf(input.samples), { streams: input.streams })', { samples, streams });

describe('what the people do', () => {
    it('is a hundred turns, each one that the harness can take, and each with a limit', () => {
        expect(TURNS.reduce((n, t) => n + t.of100, 0)).toBe(100);
        const runner = read('run.mjs');
        const known = Array.from(runner.matchAll(/(?:^|[\s{,])'?([a-z][\w-]*)'?: /gm), ([, id]) => id);
        expect(TURNS.filter(({ id }) => !known.includes(id))).toEqual([]);
        const taken = Array.from(read('launch.mjs').matchAll(/take\('([\w-]+)'/g), ([, id]) => id);
        expect(BESIDE.filter(({ id }) => !taken.includes(id))).toEqual([]);
        expect([...TURNS, ...BESIDE].filter(({ kind }) => !(LIMITS[kind]! > 0))).toEqual([]);
    });

    it('falls to a turn by its share, and never outside the list', () => {
        const drawn = inLib<string[]>('Array.from({ length: 1000 }, (_, i) => lib.turnAt(i / 1000))');
        for (const { id, of100 } of TURNS) expect(drawn.filter((d) => d === id)).toHaveLength(of100 * 10);
        expect(inLib('[lib.turnAt(0), lib.turnAt(0.9999999)]')).toEqual([TURNS[0]!.id, TURNS[TURNS.length - 1]!.id]);
        expect(inLib('[lib.thinkMs(10, 0), lib.thinkMs(10, 0.5), lib.thinkMs(10, 1)]')).toEqual([5_000, 10_000, 15_000]);
    });

    it('hears of a changed item, and of nothing else', () => {
        const heard = (block: string) => inLib('lib.changedItem(input)', block);
        expect(heard('event: notice\ndata: {"kind":"workItem","op":"upsert","id":"w1","projectId":"p1","version":3}')).toBe('w1');
        for (const block of [': hb', 'retry: 2000', 'data: {"kind":"workItem","op":"delete","id":"w1"}', 'data: {"kind":"page","op":"upsert","pageId":"w1"}', 'data: not json']) expect(heard(block)).toBeNull();
    });
});

describe('the seed', () => {
    const shape = SHAPES.launch;
    const PEOPLE = 200;

    it('has an account that signs in, and may write, for each of the two hundred', () => {
        const slugs = workspaceSlugs(shape);
        expect(slugs).toHaveLength(50);
        const seats = inLib<Array<{ workspace: number; member: number }>>(`Array.from({ length: ${PEOPLE} }, (_, i) => lib.seatOf(i, ${slugs.length}))`);
        for (const { workspace, member } of seats) {
            expect(slugs).toContain(`${shape.slug}-${workspace}`);
            expect(member).toBeLessThan(shape.signIn!);
            expect(moduleRoleOf(member)).not.toBe('VIEWER');
        }
        expect(new Set(seats.map((s) => memberEmail(`${shape.slug}-${s.workspace}`, s.member))).size).toBe(PEOPLE);
        expect(read('launch.mjs')).toContain('pm-perf-launch-${seat.workspace}');
        expect(shape.slug).toBe('pm-perf-launch');
    });

    it('leaves the other shapes the workspace and the sibling they had', () => {
        expect(workspaceSlugs(SHAPES['10k'])).toEqual(['pm-perf-10k', 'pm-perf-10k-sib']);
    });
});

describe('the verdict', () => {
    it('holds when every turn was taken, answered and in time', () => {
        expect(judged(everyTurn())).toEqual({ wrong: [], slow: [] });
    });

    it('fails a run that asked for nothing, or left a turn out', () => {
        expect(judged([]).wrong).toHaveLength(2);
        expect(judged(everyTurn().filter((s) => s.id !== 'move')).wrong).toEqual(['never asked for: move']);
    });

    it('fails when more than one answer in two hundred was not what was asked for, however quick', () => {
        const all = [...everyTurn(), ...Array.from({ length: 366 }, () => sample('list-project', 5))];
        expect(all).toHaveLength(400);
        const signedOut = (n: number) => judged([...all, ...Array.from({ length: n }, () => sample('list-project', 5, { ok: false, status: 401 }))]).wrong;
        expect(signedOut(2)).toEqual([]);
        expect(signedOut(3)).toEqual(['3 of 403 answers were not what was asked for']);
    });

    it('names what is slow, and a page that could not follow changes is wrong', () => {
        const slow = everyTurn().map((s) => (s.id === 'board-load' ? { ...s, ms: LIMITS.page! + 50 } : s));
        expect(judged(slow)).toEqual({ wrong: [], slow: ['board-load'] });
        expect(judged(everyTurn(), { open: 1, reopened: 0, refused: 2 }).wrong).toEqual(['2 open pages could not follow changes']);
    });
});

describe('the seed’s own check of what it drew', () => {
    it('allows a small workspace what chance alone may do, and a large one its share', () => {
        expect(isAbout(27, 45, 0.3)).toBe(true);
        expect(isAbout(10, 45, 0.3)).toBe(false);
        expect(isAbout(4_400, 4_500, 0.3)).toBe(true);
        expect(isAbout(3_000, 4_500, 0.3)).toBe(false);
    });
});
