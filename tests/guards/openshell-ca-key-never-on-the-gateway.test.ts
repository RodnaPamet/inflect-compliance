/**
 * THE OPENSHELL GATEWAY'S CA KEY IS NEVER ON THE GATEWAY VM
 * (agent code execution Step H, #6552; owner decision 2026-12-21).
 *
 * The gateway VM runs model-written programs. A program that escaped its
 * sandbox to that host could sign itself any certificate the gateway or the app
 * trusts if the CA key were there, which it was until Step H. Now:
 *
 *   - `deploy/openshell/regenerate-pki.sh`, the VM's half, makes the server key,
 *     a CSR and the JWT key, and installs certificates signed elsewhere. It
 *     never generates a CA, never signs with one, and removes a CA key the old
 *     layout left behind.
 *   - `deploy/openshell/offline-ca.sh`, the owner's half, holds the CA and
 *     refuses to run on either production host.
 *
 * Read with comments stripped, so a comment naming `-CAkey` (the scripts'
 * headers explain the old layout) neither satisfies nor trips a check. The
 * offline script is also RUN: its refusal on a production hostname and the
 * subject check on a client CSR are behaviour, not text.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const ROOT = path.resolve(__dirname, '../..');
const VM_SCRIPT = path.join(ROOT, 'deploy/openshell/regenerate-pki.sh');
const OFFLINE_SCRIPT = path.join(ROOT, 'deploy/openshell/offline-ca.sh');

/** The script's code lines: full-line comments and blank lines dropped. */
function codeLines(file: string): string[] {
    return fs
        .readFileSync(file, 'utf8')
        .split('\n')
        .filter((l) => l.trim() !== '' && !l.trimStart().startsWith('#'));
}

describe('the VM half makes no CA and signs with none', () => {
    const code = codeLines(VM_SCRIPT);

    it('never signs with a CA key, never makes a self-signed certificate', () => {
        expect(code.filter((l) => /-CAkey\b|-x509\s+-new|req\s+-x509/.test(l))).toEqual([]);
    });

    it('names ca.key only to refuse it in check and remove it in install', () => {
        const naming = code.filter((l) => l.includes('ca.key')).map((l) => l.trim());
        expect(naming).toEqual([
            'for stale in "$PKI/ca.key" "$PKI/ca.srl" "$PKI/client/tls.key" "$PKI/client/tls.crt"; do',
            'if [[ -e "$PKI/ca.key" ]]; then',
            'echo "regenerate-pki: A CA KEY IS PRESENT at $PKI/ca.key — it belongs off this VM." >&2',
        ]);
    });

    it('fails its check while a CA key is present', () => {
        // `check` reads nothing that needs root; it reports and returns 1.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pki-check-'));
        fs.writeFileSync(path.join(dir, 'ca.key'), 'not a key');
        const res = spawnSync('bash', [VM_SCRIPT, 'check'], { env: { ...process.env, OPENSHELL_PKI_DIR: dir }, encoding: 'utf8' });
        expect(res.status).toBe(1);
        expect(res.stderr).toContain('A CA KEY IS PRESENT');
        fs.rmSync(dir, { recursive: true, force: true });
    });
});

const OPENSSL = spawnSync('openssl', ['version']).status === 0;
const itWithOpenssl = OPENSSL ? it : it.skip;

describe('the offline half refuses the production hosts', () => {
    let work: string;
    let fakeBin: string;
    beforeAll(() => {
        work = fs.mkdtempSync(path.join(os.tmpdir(), 'offline-ca-'));
        fakeBin = path.join(work, 'bin');
        fs.mkdirSync(fakeBin);
    });
    afterAll(() => fs.rmSync(work, { recursive: true, force: true }));

    const run = (args: string[], host: string | null) => {
        const env: NodeJS.ProcessEnv = { ...process.env, OPENSHELL_CA_DIR: path.join(work, 'ca') };
        if (host !== null) {
            fs.writeFileSync(path.join(fakeBin, 'hostname'), `#!/bin/sh\necho ${host}\n`, { mode: 0o755 });
            env.PATH = `${fakeBin}:${process.env.PATH}`;
        }
        return spawnSync('bash', [OFFLINE_SCRIPT, ...args], { env, encoding: 'utf8' });
    };

    it.each(['openshell-gateway', 'inflect-compliance'])('init refuses on %s and makes nothing', (host) => {
        const res = run(['init'], host);
        expect(res.status).toBe(1);
        expect(res.stderr).toContain(`refusing to run on ${host}`);
        expect(fs.existsSync(path.join(work, 'ca'))).toBe(false);
    });

    itWithOpenssl('signs a worker CSR elsewhere, refuses it on the gateway, and refuses an operator OU', () => {
        expect(run(['init'], 'owner-laptop').status).toBe(0);
        const key = path.join(work, 'client.key');
        const csr = (ou: string) => {
            const out = path.join(work, `${ou}.csr`);
            execFileSync('openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes',
                '-keyout', key, '-out', out, '-subj', `/CN=openshell-client/OU=${ou}`], { stdio: 'ignore' });
            return out;
        };
        const good = run(['sign', 'client', csr('openshell-user')], 'owner-laptop');
        expect(good.status).toBe(0);
        expect(good.stdout).toContain('-----BEGIN CERTIFICATE-----');
        expect(run(['sign', 'client', csr('openshell-user')], 'openshell-gateway').status).toBe(1);
        const operator = run(['sign', 'client', csr('operator')], 'owner-laptop');
        expect(operator.status).toBe(1);
        expect(operator.stderr).toContain('must be CN=openshell-client/OU=openshell-user');
    });
});
