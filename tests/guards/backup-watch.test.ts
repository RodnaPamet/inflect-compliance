/**
 * The dump watch: a person is told when last night's database dump is missing.
 *
 * The dump's timer lives in another repository and nothing reported its failure,
 * so a missed dump was found by whoever next ran a restore drill. The watch posts
 * `inflect-db-backup` on the metric the deployed container-health policy alerts
 * on. The script is RUN here, against a fake `gcloud` (the bucket) and a fake
 * `curl` (the metadata server and Cloud Monitoring).
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../..');
const DIR = 'deploy/backup-watch';
const read = (rel: string) => fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
const code = (rel: string) => read(rel).split('\n').filter((l) => l.trim() !== '' && !/^\s*#/.test(l));

/** 2026-12-27 at `hh:mm` UTC. */
const at = (hh: number, mm = 0, day = 27) => Date.UTC(2026, 11, day, hh, mm) / 1000;
const dump = (day: number) => [`inflect-202612${day}T021904Z.dump`, `inflect-202612${day}T021904Z.globals.sql`];

const roots: string[] = [];
afterAll(() => roots.forEach((r) => fs.rmSync(r, { recursive: true, force: true })));

/** A VM: `bucket` null cannot be read, `http` is what Cloud Monitoring answers. */
function vm() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-watch-'));
    roots.push(root);
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin);
    const exe = (name: string, body: string) => fs.writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\nR='${root}'\n${body}\n`, { mode: 0o755 });
    exe('gcloud', 'echo "$*" >>"$R/gcloud"\n[ -e "$R/bucket" ] || { echo "ERROR: 403 sekret-account" >&2; exit 1; }\n[ -s "$R/bucket" ] || { echo "ERROR: One or more URLs matched no objects." >&2; exit 1; }\ncat "$R/bucket"');
    exe('curl', 'case "$*" in\n*/token*) echo \'{"access_token":"tok-sekret","expires_in":3599}\' ;;\n*/instance/id*) echo 42 ;;\n*/instance/zone*) echo projects/1/zones/z ;;\n*timeSeries*) echo "$*" >>"$R/posts"; cat >>"$R/auth"; cat "$R/http" ;;\nesac');
    const lines = (f: string) => (fs.existsSync(path.join(root, f)) ? fs.readFileSync(path.join(root, f), 'utf8').split('\n').filter(Boolean) : []);
    return {
        pass(now: number, bucket: string[] | null, http = '200') {
            fs.rmSync(path.join(root, 'bucket'), { force: true });
            if (bucket) fs.writeFileSync(path.join(root, 'bucket'), bucket.map((o) => `gs://inflect-db-backups-hazel/inflect/${o}\n`).join(''));
            fs.writeFileSync(path.join(root, 'http'), http);
            const before = lines('posts').length;
            const p = spawnSync('bash', [path.join(REPO_ROOT, DIR, 'inflect-db-backup-watch.sh')], {
                encoding: 'utf8',
                env: { ...process.env, PATH: `${bin}:/usr/bin:/bin`, STATE_DIRECTORY: path.join(root, 'state'), BACKUP_WATCH_NOW: String(now) },
            });
            const posted = lines('posts').slice(before).map((l) => /"container":"([^"]+)".*"int64Value":"(\d)"/.exec(l)?.slice(1).join('='));
            return { status: p.status, out: p.stdout + p.stderr, posted };
        },
        lines,
    };
}

const OK = ['inflect-db-backup=1'];
const MISSING = ['inflect-db-backup=0'];

describe('what the watch reports', () => {
    it('reports 1 while last night’s dump is there, and 0 once it is 26 hours old', () => {
        expect(vm().pass(at(8), [...dump(26), ...dump(27)]).posted).toEqual(OK);
        expect(vm().pass(at(4, 18, 28), dump(27)).posted).toEqual(OK);
        const late = vm().pass(at(4, 20, 28), dump(27));
        expect(late.posted).toEqual(MISSING);
        expect(late.out).toContain('newest complete dump 2026-12-27T02:19:04Z, 26 hours old; reported 0');
        expect(late.status).toBe(0);
    });

    it('does not count a dump whose roles file is missing', () => {
        expect(vm().pass(at(8), [...dump(26), dump(27)[0]]).posted).toEqual(MISSING);
    });

    it('reports 0 for a bucket that holds no dump', () => {
        expect(vm().pass(at(8), []).posted).toEqual(MISSING);
    });

    it('goes on judging the last dump seen while the bucket cannot be read', () => {
        const host = vm();
        host.pass(at(8), dump(27));
        const broken = host.pass(at(9), null);
        expect(broken.posted).toEqual(OK);
        expect(broken.out).toContain('could not be read');
        expect(host.pass(at(5, 0, 28), null).posted).toEqual(MISSING);
    });

    it('reports nothing, and fails, when it has never seen the bucket', () => {
        const r = vm().pass(at(8), null);
        expect(r.posted).toEqual([]);
        expect(r.status).toBe(1);
    });

    it('fails when Cloud Monitoring does not take the report', () => {
        expect(vm().pass(at(8), dump(27), '403').status).toBe(1);
    });

    it('posts on every pass and reads the bucket every 15 minutes', () => {
        const host = vm();
        for (let m = 0; m < 16; m++) expect(host.pass(at(8, m), dump(27)).posted).toEqual(OK);
        expect(host.lines('gcloud')).toHaveLength(2);
    });

    it('prints no error text and never puts the token on a command line', () => {
        const host = vm();
        const said = [host.pass(at(8), null).out, host.pass(at(8, 1), dump(27)).out].join('\n');
        expect(said).not.toContain('sekret');
        expect(host.lines('posts').filter((l) => l.includes('sekret'))).toEqual([]);
        expect(host.lines('auth')).toEqual(['Authorization: Bearer tok-sekret']);
    });
});

describe('it is installed, runs every minute, and somebody is listening', () => {
    it('the timer starts the service, which runs the script apply.sh installs', () => {
        expect(code(`${DIR}/inflect-db-backup-watch.service`).filter((l) => l.startsWith('ExecStart='))).toEqual(['ExecStart=/bin/bash /usr/local/lib/inflect-backup-watch/inflect-db-backup-watch.sh']);
        const timer = code(`${DIR}/inflect-db-backup-watch.timer`);
        expect(timer).toEqual(expect.arrayContaining(['OnUnitInactiveSec=60s', 'Unit=inflect-db-backup-watch.service', 'WantedBy=timers.target']));
        const pushed = code('deploy/apply.sh').map((l) => /^\s*"\$\{SCRIPT_DIR\}\/(backup-watch\/[^:]+):([^"]+)"$/.exec(l)).filter((m) => m !== null);
        expect(pushed.map((m) => [m[1], m[2]])).toEqual([
            ['backup-watch/inflect-db-backup-watch.sh', '/usr/local/lib/inflect-backup-watch/inflect-db-backup-watch.sh'],
            ['backup-watch/inflect-db-backup-watch.service', '/etc/systemd/system/inflect-db-backup-watch.service'],
            ['backup-watch/inflect-db-backup-watch.timer', '/etc/systemd/system/inflect-db-backup-watch.timer'],
        ]);
    });

    it('the deployed policy alerts on any series of that metric below 1', () => {
        const policy = JSON.parse(read('infra/alerts/policies/container-health.json'));
        const threshold = policy.conditions[0].conditionThreshold;
        expect(threshold.filter).toBe('metric.type="custom.googleapis.com/docker/container_health" AND resource.type="gce_instance"');
        expect([threshold.comparison, threshold.thresholdValue]).toEqual(['COMPARISON_LT', 1]);
        expect(policy.notificationChannels).toHaveLength(1);
        expect(policy.enabled).toBe(true);
    });
});
