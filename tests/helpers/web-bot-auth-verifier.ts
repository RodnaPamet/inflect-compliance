/**
 * An INDEPENDENT verifier for Web Bot Auth key directories, for tests only.
 *
 * Written from RFC 9421 §3.2, RFC 9530 and RFC 7638 directly, and deliberately sharing
 * no code with `src/lib/web-bot-auth/`: a conformance check that verified our
 * signatures with our own serialiser would only prove the serialiser agrees
 * with itself. It reads the headers as a verifier receives them — the
 * `@signature-params` line is the member's text VERBATIM, not re-serialised —
 * and judges the keys by thumbprints it computes itself.
 *
 * It holds the rules Cloudflare's published validator holds
 * (`http-signature-directory`): a sha-256 `Content-Digest` of the body as
 * received, and per key a proof over exactly `"@authority";req` and
 * `"content-digest"`. A run of that validator itself is recorded in
 * `evals/web-bot-auth/records/2026-12-21-directory-validator.json`.
 */
import { createHash, createPublicKey, verify } from 'node:crypto';

export interface DirectoryVerdict {
    /** keyid → whether that key's signature verified for the authority. */
    readonly verifiedKeyids: readonly string[];
    readonly failures: readonly string[];
}

/** Split a dictionary header on top-level commas (none occur inside our members' strings). */
function members(header: string): Map<string, string> {
    const out = new Map<string, string>();
    for (const raw of header.split(/,\s*(?=[a-z*][a-z0-9_.*-]*=)/)) {
        const eq = raw.indexOf('=');
        out.set(raw.slice(0, eq).trim(), raw.slice(eq + 1).trim());
    }
    return out;
}

function stringParam(params: string, name: string): string | null {
    const m = new RegExp(`;${name}="([^"\\\\]*)"`).exec(params);
    return m ? m[1] : null;
}

function intParam(params: string, name: string): number | null {
    const m = new RegExp(`;${name}=(\\d+)`).exec(params);
    return m ? Number(m[1]) : null;
}

/** RFC 7638 thumbprint, computed generically: required members sorted, no whitespace. */
export function independentThumbprint(jwk: Record<string, unknown>): string {
    if (jwk.kty !== 'OKP') throw new Error('only OKP keys are expected here');
    const required = ['crv', 'kty', 'x'].sort();
    const canonical = `{${required.map((k) => `${JSON.stringify(k)}:${JSON.stringify(jwk[k])}`).join(',')}}`;
    return createHash('sha256').update(canonical).digest('base64url');
}

export function verifyDirectoryResponse(input: {
    body: string;
    /** The `Content-Digest` header as received; null when the response carried none. */
    contentDigest: string | null;
    signatureInput: string;
    signature: string;
    /** The authority the verifier fetched the directory from. */
    authority: string;
    /** Verification time, seconds. */
    now: number;
}): DirectoryVerdict {
    const failures: string[] = [];
    const verifiedKeyids: string[] = [];
    const parsed = JSON.parse(input.body) as { keys: Record<string, unknown>[] };
    const byKeyid = new Map(parsed.keys.map((k) => [independentThumbprint(k), k]));
    const inputs = members(input.signatureInput);
    const sigs = members(input.signature);

    const computed = createHash('sha256').update(input.body, 'utf8').digest('base64');
    if (input.contentDigest !== `sha-256=:${computed}:`) {
        return { verifiedKeyids, failures: ['content-digest: absent, or not the sha-256 of the body received'] };
    }

    for (const [label, paramsText] of inputs) {
        const covered = /^\(([^)]*)\)/.exec(paramsText);
        if (!covered || covered[1] !== '"@authority";req "content-digest"') {
            failures.push(`${label}: covers ${covered?.[1] ?? 'nothing'}, not "@authority";req "content-digest"`);
            continue;
        }
        if (stringParam(paramsText, 'tag') !== 'http-message-signatures-directory') {
            failures.push(`${label}: wrong tag`);
            continue;
        }
        const created = intParam(paramsText, 'created');
        const expires = intParam(paramsText, 'expires');
        if (created === null || created > input.now || (expires !== null && expires <= input.now)) {
            failures.push(`${label}: outside its window`);
            continue;
        }
        const keyid = stringParam(paramsText, 'keyid');
        const jwk = keyid ? byKeyid.get(keyid) : undefined;
        if (!keyid || !jwk) {
            failures.push(`${label}: keyid names no key in the directory`);
            continue;
        }
        const sigMember = sigs.get(label);
        const sig = sigMember ? /^:([A-Za-z0-9+/=]+):$/.exec(sigMember) : null;
        if (!sig) {
            failures.push(`${label}: no signature`);
            continue;
        }
        const base = [
            `"@authority";req: ${input.authority}`,
            `"content-digest": ${input.contentDigest}`,
            `"@signature-params": ${paramsText}`,
        ].join('\n');
        const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: jwk.x as string }, format: 'jwk' });
        if (verify(null, Buffer.from(base), key, Buffer.from(sig[1], 'base64'))) {
            verifiedKeyids.push(keyid);
        } else {
            failures.push(`${label}: signature does not verify`);
        }
    }
    return { verifiedKeyids, failures };
}
