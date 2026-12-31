/**
 * `.zap/assert-scanner-signs-in.mjs`: the step before every OWASP ZAP scan that
 * asks the scanner whether it sends the sign-in.
 *
 * Until 27 December 2026 the workflows named the site `localhost:3006`. ZAP adds
 * the header where the request's HOST NAME contains the site, so it added it to
 * none, and every nightly and weekly scan saw the sign-in page alone and was green.
 *
 * Driven through the real CLI, with a stand-in for `docker` on the PATH that visits
 * the address as ZAP does: `HttpSenderAuthHeaderListener`, which compares
 * `getHostName().contains(site)`.
 */
import { spawnSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const SCRIPT = path.resolve(__dirname, '../../.zap/assert-scanner-signs-in.mjs');
const SESSION = 'next-auth.session-token=not-a-real-session';

/** What ZAP does with the three variables; `mode` plays a scanner that never gets there. */
const STAND_IN = `#!${process.execPath}
const args = process.argv.slice(2);
require('fs').writeFileSync(process.env.STAND_IN_ARGS, JSON.stringify(args));
if (process.env.STAND_IN_MODE === 'absent') { console.log('Unable to find image, token ' + process.env.ZAP_AUTH_HEADER_VALUE); process.exit(125); }
const url = new URL(args[args.indexOf('-t') + 1]);
const site = process.env.ZAP_AUTH_HEADER_SITE;
const headers = url.hostname.includes(site) ? { [process.env.ZAP_AUTH_HEADER]: process.env.ZAP_AUTH_HEADER_VALUE } : {};
const visit = (own, port) => new Promise((done, fail) => require('http').get({ host: url.hostname, port: url.port, path: port, headers: own }, (r) => r.resume().on('end', done)).on('error', fail));
(async () => {
    await visit(headers, '/');
    await visit(process.env.STAND_IN_MODE === 'once' ? {} : headers, '/robots.txt');
})();
`;

let dir: string;

beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zap-signs-in-'));
    fs.writeFileSync(path.join(dir, 'docker'), STAND_IN, { mode: 0o755 });
});

afterAll(() => {
    fs.rmSync(dir, { recursive: true, force: true });
});

function run(env: Record<string, string>, args = ['http://localhost:3006/t/acme-projects/pm']) {
    const said = path.join(dir, 'args.json');
    fs.rmSync(said, { force: true });
    const res = spawnSync(process.execPath, [SCRIPT, ...args], {
        encoding: 'utf-8',
        env: { PATH: `${dir}${path.delimiter}${process.env.PATH ?? ''}`, STAND_IN_ARGS: said, ...env } as unknown as NodeJS.ProcessEnv,
    });
    return { status: res.status, out: `${res.stdout}${res.stderr}`, args: fs.existsSync(said) ? (JSON.parse(fs.readFileSync(said, 'utf-8')) as string[]) : null };
}

const signIn = { ZAP_AUTH_HEADER: 'Cookie', ZAP_AUTH_HEADER_VALUE: SESSION, ZAP_AUTH_HEADER_SITE: 'localhost' };

describe('the step that asks the scanner whether it signs in', () => {
    it('passes when every request came with the sign-in', () => {
        const { status, out, args } = run(signIn);
        expect({ status, out }).toEqual({ status: 0, out: 'The scanner signs in: 2 requests to localhost, each with the sign-in.\n' });
        // The scanner gets the same three variables as in the scan, by name: a value would stand in the process list.
        expect(args).toEqual([
            'run', '--rm', '--network=host',
            '-e', 'ZAP_AUTH_HEADER', '-e', 'ZAP_AUTH_HEADER_VALUE', '-e', 'ZAP_AUTH_HEADER_SITE',
            'ghcr.io/zaproxy/zaproxy:stable', 'zap-baseline.py', '-t', expect.stringMatching(/^http:\/\/localhost:\d+\/$/), '-m', '1', '-I',
        ]);
    });

    it('fails when the site holds a port, as it did in every scan until 27 December 2026', () => {
        const { status, out } = run({ ...signIn, ZAP_AUTH_HEADER_SITE: 'localhost:3006' });
        expect(status).toBe(1);
        expect(out).toContain('::error::The scan would not be signed in: 2 of 2 requests came without the sign-in.');
    });

    it('fails when only some requests came with it', () => {
        const { status, out } = run({ ...signIn, STAND_IN_MODE: 'once' });
        expect(status).toBe(1);
        expect(out).toContain('1 of 2 requests came without the sign-in');
    });

    it('fails when the scanner never got there, and does not print the session', () => {
        const { status, out } = run({ ...signIn, STAND_IN_MODE: 'absent' });
        expect(status).toBe(1);
        expect(out).toContain('the scanner never reached localhost (exit 125)');
        expect(out).toContain('Unable to find image, token ***');
        expect(out).not.toContain('not-a-real-session');
    });

    it.each(['ZAP_AUTH_HEADER', 'ZAP_AUTH_HEADER_VALUE', 'ZAP_AUTH_HEADER_SITE'])('fails without %s, before it starts anything', (name) => {
        const { status, out, args } = run({ ...signIn, [name]: '' });
        expect({ status, args }).toEqual({ status: 2, args: null });
        expect(out).toContain(`::error::${name} not set`);
    });
});
