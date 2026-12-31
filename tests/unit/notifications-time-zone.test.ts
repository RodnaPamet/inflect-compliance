/**
 * The zone the daily reminders and digests go by when a deployment names none
 * (owner decision 850): Sofia, in the schedules that read the setting, and in the
 * files an operator copies from.
 */
import { execFileSync } from 'child_process';
import { readFileSync } from 'fs';
import path from 'path';
import { mdCodeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const SOFIA = 'Europe/Sofia';
const text = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

/** The zone of the daily reminders in a process of its own: the suites' `@/env` is a stand-in that knows no default. */
function reminderZone(set: string | undefined): string {
    const env: NodeJS.ProcessEnv = {
        PATH: process.env.PATH,
        NODE_ENV: 'test',
        DATABASE_URL: 'postgres://user:password@localhost:5432/db',
        NEXTAUTH_URL: 'http://localhost:3000',
        AUTH_URL: 'http://localhost:3000',
        AUTH_SECRET: 'supersecretstringthatis16charplus', // pragma: allowlist secret — test fixture (mirrors tests/unit/env.test.ts)
        JWT_SECRET: 'supersecretstringthatis16charplus', // pragma: allowlist secret — test fixture (mirrors tests/unit/env.test.ts)
        GOOGLE_CLIENT_ID: 'google-client-id',
        GOOGLE_CLIENT_SECRET: 'google-secret',
        MICROSOFT_CLIENT_ID: 'ms-client-id',
        MICROSOFT_CLIENT_SECRET: 'ms-secret',
        UPLOAD_DIR: '/tmp/uploads',
        ...(set ? { NOTIFICATIONS_TZ: set } : {}),
    };
    const script = [
        "import { SCHEDULED_JOBS } from './src/app-layer/jobs/schedules';",
        "process.stdout.write('zone=' + SCHEDULED_JOBS.find((job) => job.name === 'task-due-notification')?.tz);",
    ].join('\n');
    return execFileSync('npx', ['tsx', '-e', script], { cwd: ROOT, env, encoding: 'utf8', stdio: 'pipe' }).split('zone=')[1];
}

describe('the zone of the daily reminders', () => {
    it('is Sofia unless a deployment names another', () => {
        expect(reminderZone(undefined)).toBe(SOFIA);
        expect(reminderZone('Europe/London')).toBe('Europe/London');
    });

    it('is the one an operator copies and reads about', () => {
        expect(text('.env.production.example')).toMatch(/^NOTIFICATIONS_TZ=Europe\/Sofia$/m);
        expect(text('.env.staging.example')).toMatch(/^NOTIFICATIONS_TZ=Europe\/Sofia$/m);
        // The table names the setting and its default in code spans; the prose around them is blanked.
        expect(mdCodeOf(text('docs/deployment.md'))).toMatch(/^ +`NOTIFICATIONS_TZ` +`Europe\/Sofia`/m);
    });
});
