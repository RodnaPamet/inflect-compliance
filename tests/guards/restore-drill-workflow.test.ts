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
        // The night before last's, at 08:17 UTC: last night's is missing.
        ['a backup one night too old', { ageHours: 29.9 }, 'the newest backup is 29 hours old'],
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

/**
 * The schema comparison, run through the whole drill. Each database is a file of
 * the lines the drill's queries would list; a migration's SQL is the line it
 * adds, and "applying" it appends that line to the copy.
 */
describe('the schema comparison', () => {
    const BEFORE = ['20260101_first'];
    const LATER = '20260102_second';
    function drill(o: { live: string[]; copy: string[]; later?: string | null; applies?: boolean; dumped?: string[]; module?: { live: string[]; copy: string[] } }) {
        const object = `gs://b/inflect/2026/12/21/inflect-${stampHoursAgo(6)}.dump`;
        const s = sandbox({
            docker: `echo "docker $*" >> "$LOG"
db() { # the answer to the query on stdin, from database $1
    q="$(cat)"
    case "$q" in
    *'AS held'*) cat "$DIR/$1.module" ;;
    *pg_database_size*) echo 1 ;;
    *'FROM pg_tables WHERE tablename'*) echo owner_role ;;
    *'FROM _prisma_migrations'*) cat "$DIR/$1.migrations" ;;
    *'FROM pg_extension'*) echo vector ;;
    *"relkind IN"* | *"relkind = 'r'"*) cat "$DIR/$1.tables" ;;
    *'FROM pg_policies'* | *relforcerowsecurity* | *role_table_grants* | *pg_trigger*) echo same ;;
    *'FROM pg_roles'*) echo 1 ;;
    *'SET LOCAL ROLE app_user'*) echo t t t t ;;
    *'count(*) > 0 FROM "Tenant"'*) echo 't|t' ;;
    *'count(*) FROM "AuditLog"'*) echo 5 ;;
    *encryptedDek*) echo v1:x ;;
    esac
}
case "$*" in
"ps -qf "*) echo id ;;
"ps -aqf "*) ;;
"info -f "*) echo / ;;
"inspect "*) echo 'running healthy' ;;
*'pg_restore -l') cat "$DIR/contents" ;;
"run "* | "rm "* | *pg_isready* | *createdb* | *pg_restore*) ;;
*printenv*) echo value ;;
*"psql -X -q -U postgres -d postgres"*) ;;
*'node -e'*) echo current ;;
*" cat prisma/migrations/${LATER}/migration.sql") ${o.later === null ? 'exit 1' : `echo '${o.later ?? ''}'`} ;;
*"-U owner_role -d restored") ${o.applies === false ? 'echo "ERROR: secret-detail" >&2; exit 3' : 'cat >> "$DIR/copy.tables"'} ;;
*"-d restored") db copy ;;
*default_transaction_read_only*) db live ;;
*) exit 9 ;;
esac`,
            gcloud: `case "$2 $3" in
"ls "*) echo ${object} ;;
"objects describe") echo 5 ;;
"cp --quiet") printf 12345 > "$5" ;;
esac`,
            systemctl: '[ "$1" = is-enabled ] && echo enabled || echo active',
            df: 'printf "h\\nx 1 1 90000 1 /\\n"',
        });
        const put = (name: string, lines: string[]) => fs.writeFileSync(path.join(s.dir, name), lines.map((l) => `${l}\n`).join(''));
        put('live.migrations', o.later === undefined ? BEFORE : [...BEFORE, LATER]);
        put('copy.migrations', BEFORE);
        put('live.tables', o.live);
        put('copy.tables', o.copy);
        // `pg_restore -l`, as Postgres 16 prints it.
        put('contents', [';', '; Selected TOC Entries:', ...(o.dumped ?? o.copy).map((t, i) => `${5000 + i}; 0 ${16385 + i} TABLE DATA ${t.replace('.', ' ')} postgres`)]);
        put('live.module', o.module?.live ?? []);
        put('copy.module', o.module?.copy ?? []);
        put('key', []);
        put('meminfo', ['MemAvailable: 9000000 kB']);
        const p = spawnSync('bash', [path.join(REPO_ROOT, REMOTE), 'drill'], {
            encoding: 'utf8',
            env: {
                ...process.env, PATH: s.PATH, LOG: s.log, DIR: s.dir, DRILL_KEY_FILE: path.join(s.dir, 'key'),
                DRILL_WORK_ROOT: path.join(s.dir, 'work'), DRILL_MEMINFO: path.join(s.dir, 'meminfo'), DRILL_LOCK_FILE: path.join(s.dir, 'lock'),
            },
        });
        return { status: p.status, out: p.stdout + p.stderr, docker: fs.readFileSync(s.log, 'utf8') };
    }

    it('passes when nothing was deployed since the backup and both match', () => {
        const r = drill({ live: ['public.A', 'public.B'], copy: ['public.A', 'public.B'] });
        expect(r.out).toContain('PASS  tables: all 2 match the live database');
        expect(r.out).toContain('RESTORE DRILL PASSED');
        expect(r.status).toBe(0);
    });

    it('fails, naming the table, when the backup holds a table without its data', () => {
        const r = drill({ live: ['public.A', 'public.B'], copy: ['public.A', 'public.B'], dumped: ['public.A'] });
        expect(r.out).toContain('FAIL  table data: the backup holds no data for 1 of its tables\n      public.B\n');
        // The comparison by name sees nothing wrong.
        expect(r.out).toContain('PASS  tables: all 2 match the live database');
        expect(r.status).toBe(1);
    });

    it('applies a migration deployed since the backup to the copy, as the owner of the live tables, and still compares', () => {
        const r = drill({ live: ['public.A', 'public.New'], copy: ['public.A'], later: 'public.New' });
        expect(r.out).toContain('PASS  migrations: the 1 deployed since the backup apply to the copy');
        expect(r.out).toContain('PASS  tables: all 2 match the live database');
        expect(r.status).toBe(0);
        // Only the copy is ever written to.
        expect(r.docker.split('\n').filter((l) => l.includes('-U owner_role'))).toEqual([
            'docker exec -i restore-drill-pg psql -X -q -v ON_ERROR_STOP=1 -U owner_role -d restored',
        ]);
    });

    it('fails on a table the backup lost, whatever was deployed since', () => {
        for (const later of [undefined, 'public.New']) {
            const live = ['public.A', 'public.Lost', ...(later ? [later] : [])];
            const r = drill({ live, copy: ['public.A'], later });
            expect(r.out).toContain('FAIL  tables: 1 missing from the restored copy');
            expect(r.out).toContain('public.Lost');
            expect(r.out).not.toContain('RESTORE DRILL PASSED');
            expect(r.status).toBe(1);
        }
    });

    it('fails when a later migration does not apply to the copy, naming it and hiding the error', () => {
        const r = drill({ live: ['public.A'], copy: ['public.A'], later: 'public.New', applies: false });
        expect(r.out).toContain(`FAIL  migrations: ${LATER}, deployed since the backup, does not apply to the copy`);
        expect(r.out).not.toContain('secret-detail');
        expect(r.status).toBe(1);
    });

    it("fails when the copy holds nothing in a table of the project module that held rows before the backup, and names the table alone", () => {
        const tables = ['pm.WorkItem', 'public.A'];
        const live = ['Page empty', 'WorkItem held'];
        const kept = drill({ live: tables, copy: tables, module: { live, copy: ['Page empty', 'WorkItem held'] } });
        expect(kept.out).toContain('PASS  project module: the 1 of its tables that held rows before the backup hold rows in the copy');
        expect(kept.out).toContain("INFO  1 of the copy's tables are the project module's");
        expect(kept.status).toBe(0);
        const lost = drill({ live: tables, copy: tables, module: { live, copy: ['Page empty', 'WorkItem empty'] } });
        expect(lost.out).toContain('FAIL  project module: 1 of its tables hold rows from before the backup, and none in the copy\n      pm.WorkItem\n');
        expect(lost.status).toBe(1);
        const unused = drill({ live: tables, copy: tables, module: { live: ['WorkItem empty'], copy: ['WorkItem empty'] } });
        expect(unused.out).toContain('INFO  project module: no table of it holds a row from before the backup');
        expect(unused.status).toBe(0);
    });

    it('says the comparison was not made when a later migration cannot be read', () => {
        const r = drill({ live: ['public.A', 'public.New'], copy: ['public.A'], later: null });
        expect(r.out).toContain('were NOT compared');
        expect(r.out).not.toMatch(/(PASS|FAIL) {2}tables/);
        expect(r.docker).not.toContain('-U owner_role');
        expect(r.status).toBe(0);
    });
});

/**
 * The `continuous` drill's check of the uploaded files, run on two lists: what
 * the restored database records, and what the bucket holds. The database half
 * runs for real in `tests/integration/restore-drill-uploaded-files.test.ts`.
 */
describe('the uploaded files', () => {
    const lines = read(REMOTE).split('\n');
    const fn = lines.slice(lines.indexOf('check_files() {'), lines.findIndex((l) => l.startsWith('restored_id() {'))).join('\n');
    function check(recorded: string[], held: string[]) {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drill-files-'));
        try {
            fs.writeFileSync(path.join(dir, 'recorded'), recorded.map((l) => `${l}\n`).join(''));
            fs.writeFileSync(path.join(dir, 'bucket'), held.map((l) => `${l}\n`).join(''));
            const program = `set -euo pipefail; WORK=${dir}; BUCKET=b
                pass() { echo "PASS $*"; }; info() { echo "INFO $*"; }; fail() { echo "FAIL $*"; }
                restored_id() { echo 7; }; restored() { cat >/dev/null; cat "$WORK/recorded"; }; gcloud() { cat "$WORK/bucket"; }
                ${fn}
                check_files`;
            const p = spawnSync('bash', ['-c', program], { encoding: 'utf8' });
            return p.stdout + p.stderr;
        } finally {
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
    const LARGE = 'tenants/t/evidence/large.pdf\t31457280';
    const at = (period: number, line: string) => `continuous/7/files/${period}/${line}`;

    it('pass when every one is there at its full size, in whichever copy, a large one included', () => {
        expect(check([LARGE, 'tenants/t/a.pdf\t3'], [at(1, LARGE), at(2, 'tenants/t/a.pdf\t3'), at(2, 'tenants/t/other.pdf\t9')])).toMatch(/^PASS uploaded files: .*at its full size\n$/);
    });

    it.each([
        ['is missing', [at(2, 'tenants/t/other.pdf\t9')]],
        ['is there but cut short', [at(2, 'tenants/t/evidence/large.pdf\t26214400')]],
    ])('fail when one %s, and never name it', (_case, held) => {
        const out = check([LARGE], held);
        expect(out).toMatch(/^FAIL uploaded files: 1 /);
        expect(out).not.toContain('large.pdf');
    });

    it('say there is nothing to compare when the copy lists none, never that all are there', () => {
        expect(check([], [])).toMatch(/^INFO uploaded files: the restored copy lists none/);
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
