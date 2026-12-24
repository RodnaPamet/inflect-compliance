/**
 * Runs Cloudflare's own directory validator, `http-signature-directory`, over
 * the bytes `signedDirectoryResponse` builds, and writes the record
 * (docs/ai-architecture/web-bot-auth.md 1.4).
 *
 *   cargo install http-signature-directory --version 0.9.0 --locked
 *   npx tsx scripts/web-bot-auth/validate-directory.ts \
 *     --validator "$(command -v http-signature-directory)" --out record.json
 *
 * The bytes are served, unchanged, by a throwaway TLS server on loopback with a
 * throwaway CA, and the validator fetches the well-known path itself. Nothing
 * leaves the machine and no Inflect identity is used: both keys are published
 * test keys (RFC 9421 B.1.4 and RFC 8032 TEST 1).
 *
 * Exits 1 unless the validator accepts every directory we serve AND refuses the
 * two it must refuse. A validator that accepts everything has judged nothing.
 */
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { parseArgs, promisify } from 'node:util';

import {
    DIRECTORY_PATH,
    DIRECTORY_SIGNATURE_TAG,
    DIRECTORY_SIGNATURE_TTL_SECONDS,
    signedDirectoryResponse,
} from '../../src/lib/web-bot-auth/directory';
import { webBotAuthKeyFromSeed, type WebBotAuthKey } from '../../src/lib/web-bot-auth/key';
import { joinMembers, signMember } from '../../src/lib/web-bot-auth/message-signature';

const CRATE = 'http-signature-directory';
const CURRENT_SEED = '9f8362f87a484a954e6e740c5b4c0e84229139a20aa8ab56ff66586f6a7d29c5'; // pragma: allowlist secret
const PREVIOUS_SEED = '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60'; // pragma: allowlist secret

type Headers = Record<string, string>;
interface Served {
    headers: Headers;
    body: string;
}
interface Verdict {
    success: boolean;
    details: { keys_count: number; errors: string[] };
}

const run = promisify(execFile);

function key(seedHex: string): WebBotAuthKey {
    const k = webBotAuthKeyFromSeed(seedHex);
    if (!k) throw new Error('a published test seed was refused');
    return k;
}

/** A CA and a `localhost` certificate that live as long as this process. */
function throwawayTls(dir: string): { ca: string; cert: string; key: string } {
    const f = (name: string): string => path.join(dir, name);
    const openssl = (...args: string[]): void => {
        execFileSync('openssl', args, { stdio: ['ignore', 'ignore', 'pipe'] });
    };
    openssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
        '-subj', '/CN=web-bot-auth throwaway CA', '-addext', 'basicConstraints=critical,CA:TRUE',
        '-keyout', f('ca.key'), '-out', f('ca.pem'));
    openssl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
        '-subj', '/CN=localhost', '-keyout', f('leaf.key'), '-out', f('leaf.csr'));
    fs.writeFileSync(f('leaf.ext'), 'subjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\n');
    openssl('x509', '-req', '-days', '1', '-in', f('leaf.csr'), '-CA', f('ca.pem'), '-CAkey', f('ca.key'),
        '-CAcreateserial', '-extfile', f('leaf.ext'), '-out', f('leaf.pem'));
    return { ca: f('ca.pem'), cert: fs.readFileSync(f('leaf.pem'), 'utf8'), key: fs.readFileSync(f('leaf.key'), 'utf8') };
}

async function main(): Promise<void> {
    const { values } = parseArgs({ options: { validator: { type: 'string' }, out: { type: 'string' } } });
    if (!values.validator || !values.out) throw new Error('usage: --validator <path> --out <record.json>');
    const validator = values.validator;

    const { stdout: version } = await run(validator, ['--version']);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wba-directory-'));
    let served: Served = { headers: {}, body: '' };
    const tls = throwawayTls(dir);
    const server = https.createServer({ cert: tls.cert, key: tls.key }, (req, res) => {
        if (req.method !== 'GET' || req.url !== DIRECTORY_PATH) {
            res.writeHead(404).end();
            return;
        }
        res.writeHead(200, served.headers).end(served.body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

    try {
        const authority = `localhost:${(server.address() as AddressInfo).port}`;
        const now = Math.floor(Date.now() / 1000);

        const judge = async (s: Served): Promise<{ exitCode: number; verdict: Verdict }> => {
            served = s;
            // A bare environment: no proxy between the validator and loopback,
            // and the throwaway CA is the only one it trusts.
            const env = { PATH: process.env.PATH ?? '', SSL_CERT_FILE: tls.ca } as unknown as NodeJS.ProcessEnv;
            const done = await run(validator, [`https://${authority}`], { env, timeout: 30_000 }).then(
                (r) => ({ exitCode: 0, said: r.stdout }),
                // A refusal is said on stderr, with a line after the JSON.
                (e: { code?: number; stderr?: string; message: string }) => {
                    if (typeof e.code !== 'number' || !e.stderr) throw new Error(`the validator did not run: ${e.message}`);
                    return { exitCode: e.code, said: e.stderr };
                },
            );
            const json = done.said.slice(done.said.indexOf('{'), done.said.lastIndexOf('}') + 1);
            return { exitCode: done.exitCode, verdict: JSON.parse(json) as Verdict };
        };

        const accepted = [];
        for (const [name, seedsHex] of [
            ['one key', [CURRENT_SEED]],
            ['current and previous key during a rotation', [CURRENT_SEED, PREVIOUS_SEED]],
        ] as const) {
            const [current, previous] = seedsHex.map(key);
            const { headers, body } = signedDirectoryResponse({ current, previous }, authority, now);
            const result = await judge({ headers: { ...headers }, body });
            accepted.push({ name, seedsHex, headers, body, ...result });
        }

        const current = key(CURRENT_SEED);
        const ours = signedDirectoryResponse({ current }, authority, now);
        const { 'Content-Digest': _digest, ...withoutDigest } = ours.headers;
        const authorityOnly = joinMembers([
            signMember(
                'binding0',
                [{ name: '@authority', req: true, value: authority }],
                {
                    created: now,
                    expires: now + DIRECTORY_SIGNATURE_TTL_SECONDS,
                    keyid: current.keyid,
                    alg: 'ed25519',
                    tag: DIRECTORY_SIGNATURE_TAG,
                },
                current.privateKey,
            ),
        ]);
        const refused = [];
        for (const [name, headers] of [
            [
                'a proof over the authority only, with no digest',
                { ...withoutDigest, 'Signature-Input': authorityOnly.signatureInput, Signature: authorityOnly.signature },
            ],
            ['signed for another authority', { ...signedDirectoryResponse({ current }, 'other.example', now).headers }],
        ] as const) {
            const { exitCode, verdict } = await judge({ headers: { ...headers }, body: ours.body });
            refused.push({ name, headers, exitCode, errors: verdict.details.errors });
        }

        const wrong = [
            ...accepted
                .filter((c) => c.exitCode !== 0 || !c.verdict.success || c.verdict.details.keys_count !== c.seedsHex.length)
                .map((c) => `REFUSED what we serve (${c.name}): ${JSON.stringify(c.verdict)}`),
            ...refused.filter((c) => c.exitCode === 0).map((c) => `ACCEPTED what it must refuse (${c.name})`),
        ];

        const record = {
            record: "web-bot-auth key directory, judged by Cloudflare's published validator",
            roadmap: 'docs/ai-architecture/web-bot-auth.md, step 1.4',
            date: new Date(now * 1000).toISOString().slice(0, 10),
            oracle: { crate: CRATE, version: version.trim().replace(`${CRATE} `, ''), source: 'https://github.com/cloudflare/web-bot-auth' },
            how: 'scripts/web-bot-auth/validate-directory.ts: the bytes signedDirectoryResponse() returned were served, unchanged, by a throwaway TLS server on loopback with a throwaway CA, and the validator fetched the well-known path itself. Both keys are published test keys.',
            authority,
            now,
            accepted,
            refused,
        };
        fs.writeFileSync(values.out, `${JSON.stringify(record, null, 4)}\n`);

        for (const c of accepted) process.stdout.write(`${c.exitCode === 0 ? 'accepted' : 'REFUSED'}  ${c.name}\n`);
        for (const c of refused) process.stdout.write(`${c.exitCode === 0 ? 'ACCEPTED' : 'refused'}   ${c.name}: ${c.errors.join('; ')}\n`);
        for (const w of wrong) process.stderr.write(`${w}\n`);
        if (wrong.length > 0) process.exitCode = 1;
    } finally {
        server.close();
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

main().catch((e: unknown) => {
    process.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
});
