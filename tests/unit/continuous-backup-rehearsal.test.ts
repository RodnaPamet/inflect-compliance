/**
 * Continuous backup and the restore to a chosen minute, RUN end to end by
 * `deploy/continuous-backup/rehearse.sh` against real Postgres 16 binaries.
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

const SCRIPT = path.resolve(__dirname, '../../deploy/continuous-backup/rehearse.sh');
const PGBIN = process.env.PGBIN ?? '/usr/lib/postgresql/16/bin';
const HAVE_POSTGRES = fs.existsSync(path.join(PGBIN, 'pg_receivewal')) && fs.existsSync(path.join(PGBIN, 'initdb'));

describe('the continuous backup rehearsal', () => {
    // A runner without the binaries must not read as a rehearsal that held.
    if (process.env.CI) it('has the Postgres 16 binaries to run with', () => expect(HAVE_POSTGRES).toBe(true));

    (HAVE_POSTGRES ? it : it.skip)('holds', () => {
        const run = spawnSync('bash', [SCRIPT], { encoding: 'utf8', timeout: 280_000, env: { ...process.env, PGBIN } });
        const lines = run.stdout.split('\n');
        expect({ status: run.status, held: lines.includes('THE REHEARSAL HELD'), bad: lines.filter((l) => l.startsWith('BAD')) })
            .toEqual({ status: 0, held: true, bad: [] });
    }, 300_000);
});
