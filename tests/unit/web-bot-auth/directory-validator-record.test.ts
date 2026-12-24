/**
 * The key directory, as Cloudflare's own validator judged it.
 *
 * `evals/web-bot-auth/records/<date>-directory-validator.json` records a run of
 * `http-signature-directory` over the bytes `signedDirectoryResponse` built.
 * The validator is a Rust program and is not run here; what this holds is that
 * the newest recorded verdict is still ABOUT today's directory. Ed25519 is
 * deterministic, so the same keys, authority and second give the same bytes: a
 * change to the body, a header or what the signature covers fails this, and the
 * record is then made again by running the validator, never by editing it:
 * `.github/workflows/web-bot-auth-directory.yml`, by hand on the branch, or
 * `scripts/web-bot-auth/validate-directory.ts` on a machine with Rust.
 */
import fs from 'node:fs';
import path from 'node:path';

import * as yaml from 'js-yaml';

import { signedDirectoryResponse } from '@/lib/web-bot-auth/directory';
import { webBotAuthKeyFromSeed } from '@/lib/web-bot-auth/key';

interface ValidatorRecord {
    oracle: { crate: string; version: string };
    authority: string;
    now: number;
    accepted: {
        name: string;
        seedsHex: string[];
        headers: Record<string, string>;
        body: string;
        exitCode: number;
        verdict: { success: boolean; details: { keys_count: number; validated_keys: { signature_verified: boolean }[] } };
    }[];
    refused: { name: string; exitCode: number; errors: string[] }[];
}

const ROOT = path.resolve(__dirname, '../../..');
const RECORDS = path.join(ROOT, 'evals/web-bot-auth/records');
const newest = fs
    .readdirSync(RECORDS)
    .filter((f) => /^\d{4}-\d{2}-\d{2}-directory-validator\.json$/.test(f))
    .sort()
    .at(-1)!;
const record = JSON.parse(fs.readFileSync(path.join(RECORDS, newest), 'utf8')) as ValidatorRecord;

it.each(record.accepted)('$name: what the validator accepted is what we serve today', (c) => {
    const [current, previous] = c.seedsHex.map((s) => webBotAuthKeyFromSeed(s)!);
    const served = signedDirectoryResponse({ current, previous }, record.authority, record.now);
    expect(served.body).toBe(c.body);
    expect(served.headers).toEqual(c.headers);

    expect(c.exitCode).toBe(0);
    expect(c.verdict.success).toBe(true);
    expect(c.verdict.details.keys_count).toBe(c.seedsHex.length);
    expect(c.verdict.details.validated_keys.map((k) => k.signature_verified)).toEqual(c.seedsHex.map(() => true));
});

it('the run could refuse: a proof without the digest, and one for another authority', () => {
    expect(record.refused.map((r) => r.exitCode)).toEqual([1, 1]);
    expect(record.refused[0].errors).toEqual([expect.stringContaining('missing Content-Digest')]);
    expect(record.refused[1].errors).toEqual([expect.stringContaining('signature verification failed')]);
});

it('the weekly check runs the validator version the record names', () => {
    const workflow = yaml.load(
        fs.readFileSync(path.join(ROOT, '.github/workflows/web-bot-auth-directory.yml'), 'utf8'),
    ) as { env: Record<string, string> };
    expect({ crate: workflow.env.CRATE, version: workflow.env.VALIDATOR_VERSION }).toEqual({
        crate: record.oracle.crate,
        version: record.oracle.version,
    });
});
