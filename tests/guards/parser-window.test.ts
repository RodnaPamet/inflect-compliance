/**
 * The document parser's nightly window (ragflow.md Phase 1.3; the capacity
 * budget's window rule, owner 2026-11-13).
 *
 * `docling` sits under a Compose profile, and two host timers decide when it
 * exists: the start opens the window at 00:15 UTC, the stop REMOVES the
 * container at 01:45 and again hourly as a backstop. Each assertion below is a
 * property one careless edit would undo with nothing failing at deploy time:
 * a start that runs at any hour, a stop that only stops (the container and its
 * tmpfs survive), a `down` that takes the stack with it, a stop calendar that
 * fires inside the window, a window that overlaps the 02:00 nightly chain.
 *
 * The script is RUN here, against a fake `docker` and a pinned clock
 * (PARSER_NOW_HHMM), so its assertions are on what it does.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

import { SCHEDULED_JOBS } from '@/app-layer/jobs/schedules';

const REPO_ROOT = path.resolve(__dirname, '../..');
const SCRIPT = 'deploy/parser/inflect-parser-window.sh';
const UNITS = 'deploy/parser';
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/** Every value of `key=` in a unit file, comments skipped. */
function unitValues(rel: string, key: string): string[] {
    return read(rel)
        .split('\n')
        .filter((l) => !l.startsWith('#'))
        .map((l) => new RegExp(`^${key}=(.*)$`).exec(l)?.[1])
        .filter((v): v is string => v !== undefined);
}

/** apply.sh's HOST_CONFIG_SET, `local:remote`, ${SCRIPT_DIR} resolved. */
function hostConfigSet(): { local: string; remote: string }[] {
    const lines = read('deploy/apply.sh').split('\n');
    const start = lines.indexOf('HOST_CONFIG_SET=(');
    const end = lines.findIndex((l, i) => i > start && l === ')');
    if (start < 0 || end < 0) throw new Error('HOST_CONFIG_SET=( … ) not found in apply.sh');
    return lines
        .slice(start + 1, end)
        .map((l) => /^\s*"\$\{SCRIPT_DIR\}\/([^:]+):([^"]+)"\s*$/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => ({ local: `deploy/${m[1]}`, remote: m[2] }));
}

const minutes = (hh: number, mm: number) => hh * 60 + mm;
const WINDOW_START = minutes(0, 15);
const WINDOW_END = minutes(1, 45);

describe('the units', () => {
    it('apply.sh pushes the script and both service/timer pairs as host config', () => {
        expect(hostConfigSet().filter((e) => e.local.startsWith('deploy/parser/'))).toEqual([
            { local: SCRIPT, remote: '/usr/local/lib/inflect-parser/inflect-parser-window.sh' },
            { local: `${UNITS}/inflect-parser-start.service`, remote: '/etc/systemd/system/inflect-parser-start.service' },
            { local: `${UNITS}/inflect-parser-start.timer`, remote: '/etc/systemd/system/inflect-parser-start.timer' },
            { local: `${UNITS}/inflect-parser-stop.service`, remote: '/etc/systemd/system/inflect-parser-stop.service' },
            { local: `${UNITS}/inflect-parser-stop.timer`, remote: '/etc/systemd/system/inflect-parser-stop.timer' },
        ]);
    });

    it('each service runs the pushed script through bash, as a oneshot, with its action', () => {
        expect(unitValues(`${UNITS}/inflect-parser-start.service`, 'ExecStart')).toEqual([
            '/bin/bash /usr/local/lib/inflect-parser/inflect-parser-window.sh start',
        ]);
        expect(unitValues(`${UNITS}/inflect-parser-stop.service`, 'ExecStart')).toEqual([
            '/bin/bash /usr/local/lib/inflect-parser/inflect-parser-window.sh stop',
        ]);
        for (const u of ['start', 'stop']) {
            expect(unitValues(`${UNITS}/inflect-parser-${u}.service`, 'Type')).toEqual(['oneshot']);
            expect(unitValues(`${UNITS}/inflect-parser-${u}.service`, 'NoNewPrivileges')).toEqual(['yes']);
        }
    });

    it('the start fires at 00:15 UTC only, and never late', () => {
        expect(unitValues(`${UNITS}/inflect-parser-start.timer`, 'OnCalendar')).toEqual(['*-*-* 00:15:00 UTC']);
        expect(unitValues(`${UNITS}/inflect-parser-start.timer`, 'Persistent')).toEqual(['false']);
        expect(unitValues(`${UNITS}/inflect-parser-start.timer`, 'Unit')).toEqual(['inflect-parser-start.service']);
    });

    it('the stop fires at 01:45 and hourly outside the window, and catches up after downtime', () => {
        expect(unitValues(`${UNITS}/inflect-parser-stop.timer`, 'OnCalendar')).toEqual([
            '*-*-* 01:45:00 UTC',
            '*-*-* 02..23:45:00 UTC',
        ]);
        expect(unitValues(`${UNITS}/inflect-parser-stop.timer`, 'Persistent')).toEqual(['true']);
        expect(unitValues(`${UNITS}/inflect-parser-stop.timer`, 'Unit')).toEqual(['inflect-parser-stop.service']);
        // No elapse of the stop falls inside the window it closes.
        const elapses = [minutes(1, 45), ...Array.from({ length: 22 }, (_, i) => minutes(i + 2, 45))];
        expect(elapses.filter((m) => m >= WINDOW_START && m < WINDOW_END)).toEqual([]);
    });

    it('both timers are wanted by timers.target', () => {
        for (const u of ['start', 'stop']) {
            expect(unitValues(`${UNITS}/inflect-parser-${u}.timer`, 'WantedBy')).toEqual(['timers.target']);
        }
    });
});

/**
 * The window rule's no-overlap clause: two windows never overlap. The other
 * nightly window is the worker's 02:00-05:30 chain (C1b measures it as one);
 * the parser's must end before it starts, and before the 01:53 job the
 * capacity budget names as its neighbour.
 */
describe('the window, against the scheduled jobs', () => {
    const daily = SCHEDULED_JOBS.map((j) => /^(\d{1,2}) (\d{1,2}) \* \* \*$/.exec(j.pattern))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => minutes(Number(m[2]), Number(m[1])));

    it('reads the daily jobs (the check is not vacuous)', () => {
        expect(daily).toContain(minutes(2, 0));
        expect(daily).toContain(minutes(1, 53));
    });

    it('ends before the nightly chain opens at 02:00 and before the 01:53 job', () => {
        const chainStart = Math.min(...daily.filter((m) => m >= minutes(2, 0)));
        expect(chainStart).toBe(minutes(2, 0));
        expect(WINDOW_END).toBeLessThan(chainStart);
        const nextAfter = Math.min(...daily.filter((m) => m >= WINDOW_END));
        expect(nextAfter).toBe(minutes(1, 53));
    });

    it('the script states the same window the timers do', () => {
        const code = read(SCRIPT).split('\n');
        expect(code.filter((l) => /^WINDOW_(START|END)=/.test(l))).toEqual(['WINDOW_START=0015', 'WINDOW_END=0145']);
    });
});

describe('the window script, run against a fake docker', () => {
    type Opts = {
        /** What `config --services` lists with the profile, and without. */
        withProfile?: string[];
        withoutProfile?: string[];
        /** The container compose holds for docling before the call. */
        present?: boolean;
        health?: string;
        /** `rm --stop` leaves the container in place. */
        rmFails?: boolean;
        /** Extra service names listed after the named ones, by both lists. */
        extra?: number;
    };

    function run(action: string, nowHhmm: string, opts: Opts = {}) {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-window-'));
        const bin = path.join(root, 'bin');
        const dir = path.join(root, 'opt');
        fs.mkdirSync(bin);
        fs.mkdirSync(dir);
        const calls = path.join(root, 'calls');
        const state = path.join(root, 'present');
        if (opts.present) fs.writeFileSync(state, 'c0ffee\n');
        fs.writeFileSync(
            path.join(bin, 'docker'),
            [
                '#!/usr/bin/env bash',
                'printf "%s\\n" "$*" >> "$FAKE_CALLS"',
                'if [ "$1" = inspect ]; then echo "$FAKE_HEALTH"; exit 0; fi',
                '[ "$1" = compose ] || exit 9',
                'shift; profile=0; args=()',
                'while [ $# -gt 0 ]; do case "$1" in --env-file|-f) shift ;; --profile) profile=1; shift ;; *) args+=("$1") ;; esac; shift; done',
                'case "${args[0]}" in',
                '  config) if [ $profile = 1 ]; then printf "%s\\n" $FAKE_WITH; else printf "%s\\n" $FAKE_WITHOUT; fi; [ -z "${FAKE_EXTRA:-}" ] || seq -f "service-%g" 1 "$FAKE_EXTRA"; exit $? ;;',
                '  up) echo c0ffee > "$FAKE_STATE" ;;',
                '  ps) [ -f "$FAKE_STATE" ] && cat "$FAKE_STATE" ;;',
                '  rm) [ -n "${FAKE_RM_FAILS:-}" ] || rm -f "$FAKE_STATE" ;;',
                '  *) exit 9 ;;',
                'esac',
                'exit 0',
                '',
            ].join('\n'),
            { mode: 0o755 },
        );
        // `sleep` is instant here: the health loop is bounded by its own count.
        fs.writeFileSync(path.join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n', { mode: 0o755 });
        const env: NodeJS.ProcessEnv = {
            NODE_ENV: 'test',
            PATH: `${bin}:/usr/bin:/bin`,
            PARSER_REMOTE_DIR: dir,
            PARSER_NOW_HHMM: nowHhmm,
            PARSER_HEALTH_WAIT_SECONDS: '20',
            FAKE_CALLS: calls,
            FAKE_STATE: state,
            FAKE_HEALTH: opts.health ?? 'healthy',
            FAKE_WITH: (opts.withProfile ?? ['docling', 'worker']).join(' '),
            FAKE_WITHOUT: (opts.withoutProfile ?? ['worker']).join(' '),
            ...(opts.rmFails ? { FAKE_RM_FAILS: '1' } : {}),
            ...(opts.extra ? { FAKE_EXTRA: String(opts.extra) } : {}),
        };
        const p = spawnSync('bash', [path.join(REPO_ROOT, SCRIPT), action], { env, encoding: 'utf8' });
        const made = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').split('\n').filter(Boolean) : [];
        const present = fs.existsSync(state);
        fs.rmSync(root, { recursive: true, force: true });
        return { status: p.status, out: `${p.stdout}${p.stderr}`.trim().split('\n'), calls: made, present };
    }

    const sub = (calls: string[], s: string) => calls.filter((c) => c.startsWith('compose ') && c.includes(` ${s}`));

    it.each(['0014', '0145', '1200', '2359'])('refuses to start at %s UTC, outside the window, and calls no docker', (t) => {
        const r = run('start', t);
        expect(r.status).toBe(0);
        expect(r.out).toEqual(['parser-window: refusing to start docling: the time is outside the 00:15-01:45 window']);
        expect(r.calls).toEqual([]);
        expect(r.present).toBe(false);
    });

    it.each(['0015', '0100', '0144'])('starts docling at %s UTC, alone and under its profile, and waits for health', (t) => {
        const r = run('start', t);
        expect(r.status).toBe(0);
        expect(r.out[r.out.length - 1]).toBe('parser-window: docling healthy after 0s');
        const ups = sub(r.calls, 'up');
        expect(ups).toEqual(['compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml --profile parser up -d --no-deps docling']);
        expect(r.present).toBe(true);
    });

    // `grep -q` exits at its first match; under `pipefail` the writer's
    // SIGPIPE then failed the whole check whatever it found (this test, red
    // in CI and once locally). A long service list makes the race certain.
    it('reads a long service list without a SIGPIPE deciding the check, either way', () => {
        // About 1.7 MB after the match, far past a pipe's 64 KiB buffer.
        const extra = 120_000;
        const r = run('start', '0015', { extra });
        expect(r.status).toBe(0);
        expect(sub(r.calls, 'up')).toHaveLength(1);
        const outside = run('start', '0015', { extra, withoutProfile: ['docling', 'worker'] });
        expect(outside.status).toBe(1);
        expect(sub(outside.calls, 'up')).toEqual([]);
    });

    it('refuses to start a docling the live file does not define under the profile', () => {
        const r = run('start', '0015', { withProfile: ['worker'] });
        expect(r.status).toBe(1);
        expect(sub(r.calls, 'up')).toEqual([]);
    });

    it('refuses to start a docling defined OUTSIDE the profile (it would run all day)', () => {
        const r = run('start', '0015', { withoutProfile: ['docling', 'worker'] });
        expect(r.status).toBe(1);
        expect(r.out).toContain('parser-window: docling is defined OUTSIDE the parser profile, so it would run all day; nothing started');
        expect(sub(r.calls, 'up')).toEqual([]);
    });

    it('removes a parser that never becomes healthy, and fails', () => {
        const r = run('start', '0015', { health: 'starting' });
        expect(r.status).toBe(1);
        expect(r.out[r.out.length - 1]).toBe('parser-window: docling not healthy after 20s (state: starting); removing it');
        expect(sub(r.calls, 'rm')).toHaveLength(1);
        expect(r.present).toBe(false);
    });

    it.each(['0145', '1245', '0030'])('stop at %s removes the container, whatever the hour', (t) => {
        const r = run('stop', t, { present: true });
        expect(r.status).toBe(0);
        expect(r.out).toEqual(['parser-window: docling stopped and removed']);
        expect(sub(r.calls, 'rm')).toEqual(['compose --env-file .env --env-file .env.prod -f docker-compose.prod.yml --profile parser rm --stop --force docling']);
        expect(r.present).toBe(false);
    });

    it('stop with no container changes nothing', () => {
        const r = run('stop', '0145');
        expect(r.status).toBe(0);
        expect(r.out).toEqual(['parser-window: docling is not present; nothing to stop']);
        expect(sub(r.calls, 'rm')).toEqual([]);
    });

    it('stop fails, loudly, when the container survives rm --stop', () => {
        const r = run('stop', '0145', { present: true, rmFails: true });
        expect(r.status).toBe(1);
        expect(r.out).toEqual(['parser-window: docling is STILL present after rm --stop']);
    });

    it('never takes the stack down, and names docling in every compose action', () => {
        const code = read(SCRIPT).split('\n').filter((l) => !/^\s*#/.test(l));
        expect(code.filter((l) => /\bcompose\s+.*\bdown\b/.test(l) || /\bdown\b/.test(l))).toEqual([]);
        const actions = code.filter((l) => /\bcompose (up|rm|stop|start|restart|kill)\b/.test(l));
        expect(actions.length).toBe(3);
        expect(actions.filter((l) => !l.includes('"$SERVICE"'))).toEqual([]);
    });
});
