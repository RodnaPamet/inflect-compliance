/**
 * The production restore drill reads production and restores beside it.
 *
 * `.github/workflows/restore-drill.yml` runs `deploy/restore-drill/remote.sh`
 * as root on the production VM. What must stay true, and is not visible from a
 * green run: a person approves every run; the live database is only read; the
 * restore goes into a container with no network; nothing customer-owned reaches
 * the public log; and a backup that is missing, old or incomplete is refused
 * rather than drilled.
 *
 * The scripts are RUN here against fake `docker` and `gcloud`. Whether a real
 * dump restores is what the drill itself answers, against production's.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as yaml from 'js-yaml';

const REPO_ROOT = path.resolve(__dirname, '../..');
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const VM = 'deploy/restore-drill/vm.sh';
const REMOTE = 'deploy/restore-drill/remote.sh';

/** Code lines, continuations joined: comments and blank lines dropped. */
const code = (rel: string) =>
    read(rel)
        .split('\n')
        .filter((l) => l.trim() !== '' && !/^\s*#/.test(l))
        .join('\n')
        .replace(/\\\n\s*/g, '')
        .split('\n');

type Step = { uses?: string; with?: Record<string, unknown>; env?: Record<string, string>; run?: string };
const wf = yaml.load(read('.github/workflows/restore-drill.yml')) as {
    on: { schedule: { cron: string }[]; workflow_dispatch: { inputs: Record<string, { type?: string; options?: string[] }> } };
    permissions: Record<string, string>;
    concurrency: { 'cancel-in-progress': boolean };
    jobs: Record<string, { name: string; if: string; environment?: string; 'timeout-minutes'?: number; steps: Step[] }>;
};
const job = wf.jobs['restore-drill'];

describe('the restore drill workflow', () => {
    it('runs only from main, in the environment whose reviewer approves each run', () => {
        expect(Object.keys(wf.jobs)).toEqual(['restore-drill']);
        expect(job.if).toBe("github.ref == 'refs/heads/main'");
        expect(job.environment).toBe('production');
        expect(job['timeout-minutes']).toBeGreaterThan(0);
    });

    it('is monthly and dispatchable, and a run is never cancelled part way', () => {
        expect(Object.keys(wf.on).sort()).toEqual(['schedule', 'workflow_dispatch']);
        expect(wf.on.schedule.map((s) => s.cron.split(' ').slice(2).join(' '))).toEqual(['1 * *']);
        expect(wf.concurrency['cancel-in-progress']).toBe(false);
    });

    it('takes one input, a choice of three modes, passed as a value', () => {
        expect(Object.keys(wf.on.workflow_dispatch.inputs)).toEqual(['mode']);
        expect(wf.on.workflow_dispatch.inputs.mode).toMatchObject({ type: 'choice', options: ['preflight', 'drill', 'continuous'] });
        expect(job.steps.filter((s) => s.run).map((s) => s.run)).toEqual(['deploy/restore-drill/vm.sh "$MODE"']);
    });

    it('holds an OIDC token and read access to the code, no key and no secret', () => {
        expect(wf.permissions).toEqual({ contents: 'read', 'id-token': 'write' });
        const auth = job.steps.filter((s) => s.uses?.startsWith('google-github-actions/auth@'));
        expect(auth.map((s) => Object.keys(s.with ?? {}).sort())).toEqual([['service_account', 'workload_identity_provider']]);
        expect(JSON.stringify(job.steps)).not.toContain('secrets.');
    });
});

describe('the scripts', () => {
    it.each([VM, REMOTE])('%s is executable and never traces its commands', (rel) => {
        expect(fs.statSync(path.join(REPO_ROOT, rel)).mode & 0o111).not.toBe(0);
        expect(code(rel).filter((l) => /set\s+-[a-z]*x|xtrace/.test(l))).toEqual([]);
    });

    it('restores into a container with no network, no published port and no kept log', () => {
        const runs = code(REMOTE).filter((l) => /\bdocker run\b/.test(l));
        expect(runs).toHaveLength(1);
        expect(runs[0]).toContain('--network none');
        expect(runs[0]).toContain('--log-driver none');
        expect(runs[0]).toContain('--memory ');
        expect(runs[0]).not.toMatch(/\s(-p|--publish|-v|--volume|--mount|--privileged)[\s=]/);
    });

    it("touches production's postgres only to read its name, its image and read-only queries", () => {
        const uses = code(REMOTE).filter((l) => /\bdocker\b.*"\$LIVE_PG"/.test(l));
        expect(uses.length).toBeGreaterThan(0);
        expect(
            uses.filter(
                (l) =>
                    !/docker exec "\$LIVE_PG" printenv POSTGRES_(USER|DB)\)/.test(l) &&
                    !/docker inspect -f '\{\{\.Image\}\}' "\$LIVE_PG"/.test(l) &&
                    !/docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on [^']*' "\$LIVE_PG" psql /.test(l),
            ),
        ).toEqual([]);
    });

    it('removes no container but its own', () => {
        const removals = code(REMOTE).filter((l) => /\bdocker (rm|stop|kill|restart|compose)\b/.test(l));
        expect(removals.length).toBeGreaterThan(0);
        expect(removals.filter((l) => !l.includes('docker rm -f -v "$DRILL_CONTAINER"'))).toEqual([]);
    });

    it('never lets an error from postgres or pg_restore reach the log', () => {
        const calls = code(REMOTE).filter((l) => /\b(psql -X|pg_restore --|createdb -U)/.test(l));
        expect(calls.length).toBeGreaterThanOrEqual(5);
        expect(calls.filter((l) => !/2>(\/dev\/null|"\$WORK\/err"|&1)/.test(l))).toEqual([]);
    });
});

// ── behaviour, against fakes ─────────────────────────────────────────────────

const dirs: string[] = [];
function sandbox(fakes: Record<string, string>) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'restore-drill-'));
    dirs.push(dir);
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin);
    for (const [name, body] of Object.entries(fakes)) {
        fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`, { mode: 0o755 });
    }
    return { dir, log: path.join(dir, 'log'), PATH: `${bin}:${process.env.PATH}` };
}
afterAll(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const stampHoursAgo = (h: number) =>
    new Date(Date.now() - h * 3_600_000).toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');

describe('the preflight', () => {
    function preflight(o: { ageHours?: number; listing?: 'ok' | 'empty' | 'denied'; globals?: boolean; timer?: string; memMb?: number }) {
        const object = `gs://b/inflect/2026/12/21/inflect-${stampHoursAgo(o.ageHours ?? 6)}.dump`;
        const listing = {
            ok: `echo ${object}`,
            empty: 'echo "ERROR: One or more URLs matched no objects." >&2; exit 1',
            denied: 'echo "ERROR: 403 secret-detail" >&2; exit 1',
        }[o.listing ?? 'ok'];
        const s = sandbox({
            docker: `echo "docker $*" >> "$LOG"
case "$1 $2" in
"ps -qf") echo id-$RANDOM ;;
"ps -aqf") ;;
"info -f") echo / ;;
"exec -i") cat >/dev/null; echo 0 ;;
"exec "*) echo value ;;
*) exit 9 ;;
esac`,
            gcloud: `case "$2 $3" in
"ls "*) ${listing} ;;
"objects describe") case "$4" in *.globals.sql) ${o.globals === false ? 'exit 1' : 'echo 10'} ;; *) echo 1000 ;; esac ;;
*) exit 9 ;;
esac`,
            systemctl: `[ "$1" = is-enabled ] && echo ${o.timer ?? 'enabled'} || echo active`,
        });
        fs.writeFileSync(path.join(s.dir, 'key'), '');
        fs.writeFileSync(path.join(s.dir, 'meminfo'), `MemAvailable: ${(o.memMb ?? 8000) * 1024} kB\n`);
        // The check asks `df` about real folders; a fixed answer keeps it from
        // depending on the machine that runs the test.
        fs.writeFileSync(path.join(s.dir, 'bin', 'df'), '#!/usr/bin/env bash\nprintf "h\\nx 1 1 90000 1 /\\n"\n', { mode: 0o755 });
        const p = spawnSync('bash', [path.join(REPO_ROOT, REMOTE), 'preflight'], {
            encoding: 'utf8',
            env: {
                ...process.env, PATH: s.PATH, LOG: s.log, DRILL_KEY_FILE: path.join(s.dir, 'key'),
                DRILL_WORK_ROOT: path.join(s.dir, 'work'), DRILL_MEMINFO: path.join(s.dir, 'meminfo'),
            },
        });
        return { status: p.status, out: p.stdout + p.stderr, docker: fs.readFileSync(s.log, 'utf8'), work: fs.readdirSync(path.join(s.dir, 'work')) };
    }

    it('passes on a recent, complete backup, starting no container and leaving no file', () => {
        const r = preflight({});
        expect(r.out).toContain('PREFLIGHT PASSED');
        expect(r.status).toBe(0);
        expect(r.docker).not.toMatch(/^docker (run|rm|cp|restart|stop)/m);
        expect(r.work).toEqual([]);
    });

    it.each([
        ['an old backup', { ageHours: 50 }, 'hours old'],
        ['no backup', { listing: 'empty' as const }, 'there is no database backup in the bucket'],
        ['a backup without its roles', { globals: false }, 'no roles file beside it'],
        ['a disabled backup timer', { timer: 'disabled' }, 'timer is not enabled and active'],
        ['too little memory', { memMb: 500 }, 'not enough memory'],
    ])('refuses %s', (_what, o, message) => {
        const r = preflight(o);
        expect(r.out).toContain(message);
        expect(r.out).not.toContain('PREFLIGHT PASSED');
        expect(r.status).toBe(1);
    });

    it('says UNKNOWN, not "no backup", when the bucket cannot be read, and hides the error', () => {
        const r = preflight({ listing: 'denied' });
        expect(r.status).toBe(1);
        expect(r.out).toContain('UNKNOWN');
        expect(r.out).not.toContain('there is no database backup');
        expect(r.out).not.toContain('secret-detail');
    });
});

describe('the runner half', () => {
    function vm(mode: string, o: { preflight?: number; drill?: number; continuous?: number; snapshots?: string } = {}) {
        const s = sandbox({
            gcloud: `echo "$*" >> "$LOG"
case "$*" in
*"snapshots list"*) ${o.snapshots ?? 'true'} ;;
*'remote.sh" preflight'*) echo REPORT; exit ${o.preflight ?? 0} ;;
*'remote.sh" drill'*) exit ${o.drill ?? 0} ;;
*'remote.sh" continuous'*) exit ${o.continuous ?? 0} ;;
esac`,
        });
        const p = spawnSync('bash', [path.join(REPO_ROOT, VM), mode], {
            encoding: 'utf8',
            env: { ...process.env, PATH: s.PATH, LOG: s.log, IAP_BACKOFF_SECONDS: '0', GITHUB_STEP_SUMMARY: path.join(s.dir, 'summary') },
        });
        const calls = fs.existsSync(s.log) ? fs.readFileSync(s.log, 'utf8').split('\n') : [];
        const count = (needle: string) => calls.filter((c) => c.includes(needle)).length;
        return { status: p.status, out: p.stdout + p.stderr, count };
    }

    it('a preflight never starts the drill, and removes its stage', () => {
        const r = vm('preflight');
        expect(r.status).toBe(0);
        expect(r.count('remote.sh" drill')).toBe(0);
        expect(r.count('--command rm -rf "$HOME/restore-drill-stage" --')).toBe(1);
    });

    it('a failed preflight stops the drill and fails the run', () => {
        const r = vm('drill', { preflight: 1 });
        expect(r.status).toBe(1);
        expect(r.count('remote.sh" drill')).toBe(0);
    });

    it('a failed drill fails the run', () => {
        expect(vm('drill', { drill: 1 }).status).toBe(1);
        expect(vm('drill').status).toBe(0);
    });

    it('a drill whose connection dropped is not repeated, fails, and is cleaned up', () => {
        const r = vm('drill', { drill: 255 });
        expect(r.status).not.toBe(0);
        expect(r.count('remote.sh" drill')).toBe(1);
        expect(r.count('remote.sh" cleanup')).toBe(1);
    });

    it('a continuous restore runs once, is cleaned up, and a failed one fails the run', () => {
        const r = vm('continuous');
        expect([r.status, r.count('remote.sh" continuous'), r.count('remote.sh" drill'), r.count('remote.sh" cleanup')]).toEqual([0, 1, 0, 1]);
        const failed = vm('continuous', { continuous: 1 });
        expect([failed.status, failed.count('remote.sh" continuous')]).toEqual([1, 1]);
    });

    it('reports disk snapshots as none, as present, or as UNKNOWN, and never fails on them', () => {
        expect(vm('preflight').out).toContain('WARN  disk snapshots: none');
        expect(vm('preflight', { snapshots: 'echo 2026-12-21T02:00:00' }).out).toContain('disk snapshots: 1, newest 2026-12-21');
        const unknown = vm('preflight', { snapshots: 'exit 1' });
        expect(unknown.out).toContain('UNKNOWN  disk snapshots');
        expect(unknown.status).toBe(0);
    });

    it('refuses any other mode', () => {
        expect(vm('cleanup').status).toBe(2);
    });
});
