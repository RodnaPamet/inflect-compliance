/**
 * The key directory, as Cloudflare's own validator judged it.
 *
 * `evals/web-bot-auth/records/2026-12-21-directory-validator.json` records a run
 * of `http-signature-directory` over the bytes `signedDirectoryResponse` built.
 * The validator is a Rust program and is not run here; what this holds is that
 * the recorded verdict is still ABOUT today's directory. Ed25519 is
 * deterministic, so the same keys, authority and second give the same bytes: a
 * change to the body, a header or what the signature covers fails this, and the
 * record is then made again by running the validator, never by editing it.
 */
import fs from 'node:fs';
import path from 'node:path';

import { signedDirectoryResponse } from '@/lib/web-bot-auth/directory';
import { webBotAuthKeyFromSeed } from '@/lib/web-bot-auth/key';

interface ValidatorRecord {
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

const record = JSON.parse(
    fs.readFileSync(
        path.resolve(__dirname, '../../../evals/web-bot-auth/records/2026-12-21-directory-validator.json'),
        'utf8',
    ),
) as ValidatorRecord;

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
