/**
 * Continuous backup and the restore to a chosen minute, RUN end to end by
 * `deploy/continuous-backup/rehearse.sh` against real Postgres 16 programs.
 *
 * The script stands in for docker, the bucket, systemd and Cloud Monitoring,
 * and says so in its header; Postgres, the replication slot and the shipped
 * scripts are real. About a minute. It fails here if a restore gives other
 * rows than the database held at that time, if a stopped receiver leaves a
 * hole, if an unsent change is dropped, if a damaged or missing one is
 * restored anyway, or if turning it off leaves something behind.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const FOLDER = path.resolve(__dirname, '../../deploy/continuous-backup');
const PGBIN = process.env.PGBIN ?? '/usr/lib/postgresql/16/bin';
const HAVE_POSTGRES = fs.existsSync(path.join(PGBIN, 'pg_receivewal')) && fs.existsSync(path.join(PGBIN, 'initdb'));
/**
 * Where the machine has no Postgres 16 (GitHub's runners carry a newer one),
 * the whole rehearsal runs inside the official Debian image instead: it has the
 * server programs AND the GNU tools the scripts use on the VM, which the Alpine
 * image the test database runs on has not. No network: it needs none.
 */
const IMAGE = 'postgres:16@sha256:ecbbbb0453093dc78b6b392958709fe7a7c631c1e860f0123ef4938c2c5246ea';
const HAVE_DOCKER = !HAVE_POSTGRES && spawnSync('docker', ['version'], { stdio: 'ignore' }).status === 0;
const COMMAND: readonly [string, readonly string[]] = HAVE_POSTGRES
    ? ['bash', [path.join(FOLDER, 'rehearse.sh')]]
    : ['docker', ['run', '--rm', '--network', 'none', '-v', `${FOLDER}:/rehearsal:ro`, '--entrypoint', 'bash', IMAGE, '/rehearsal/rehearse.sh']];

describe('the continuous backup rehearsal', () => {
    // A runner that can run it neither way must not read as a rehearsal that held.
    if (process.env.CI) it('has Postgres 16, its own or an image', () => expect(HAVE_POSTGRES || HAVE_DOCKER).toBe(true));

    (HAVE_POSTGRES || HAVE_DOCKER ? it : it.skip)('holds', () => {
        const run = spawnSync(COMMAND[0], COMMAND[1], { encoding: 'utf8', timeout: 280_000, env: { ...process.env, PGBIN } });
        const lines = run.stdout.split('\n');
        const held = lines.includes('THE REHEARSAL HELD');
        expect({ status: run.status, held, bad: lines.filter((l) => l.startsWith('BAD')), said: held ? '' : [...lines.slice(-15), run.stderr.slice(-1000)].join('\n') })
            .toEqual({ status: 0, held: true, bad: [], said: '' });
    }, 300_000);
});
