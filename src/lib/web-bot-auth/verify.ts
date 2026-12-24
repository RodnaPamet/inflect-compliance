/**
 * WEB BOT AUTH — judge a signed request that arrived at a public page (Phase 3
 * of docs/ai-architecture/web-bot-auth.md). Node runtime.
 *
 * ── A label, never authorization (D-L1-7) ──
 *
 * `verified` says one thing: whoever holds this key, published by this
 * directory, signed THIS request to US a moment ago. It does not say the
 * operator is honest, or may read anything. No caller may branch access,
 * limits or content on it.
 *
 * ── Two halves, and only the second can reach the network ──
 *
 * `prepareSignedRequest` is synchronous and takes nothing it could fetch with.
 * Everything that can be refused without a key is refused there: the grammar
 * and its caps, the tag, the window, what the signature covers, the algorithm,
 * the shape of the directory URL. So an unsigned or malformed request costs no
 * network call by construction, not by the order of some `if`s.
 * `settleSignedRequest` reads the directory and checks the one signature.
 *
 * ── Three answers that stay apart (D-L1-14) ──
 *
 *   `verified`    the signature holds under a key that directory publishes. The
 *                 label is the (directory URL, key) PAIR: a key alone names
 *                 nobody, since anybody may list a copy of somebody's public key.
 *   `invalid`     the request claims a Web Bot Auth signature and the claim is
 *                 wrong: malformed, outside its window, not covering what it
 *                 must, or not verifying.
 *   `unverified`  we could not tell: no directory named, a directory we could
 *                 not read or will not fetch, a key it does not list, an
 *                 algorithm or a component we do not judge.
 *   `unsigned`    no Web Bot Auth signature was made at all.
 *
 * Only `verified` is ever a label. Every failure falls to one of the others.
 *
 * ── What it deliberately does not check ──
 *
 * The nonce: nothing is stored, so a signature captured inside its window can
 * be presented again. It can only make a count larger, and refusing it would
 * need a store an anonymous caller can fill.
 *
 * The authority judged is the operator's own, from `APP_URL`, never the
 * request's `Host`: a signature made for another site must not verify here
 * because somebody named that site in a header.
 */
import { createPublicKey, verify } from 'node:crypto';

import { directoryUrlFrom, type KeyDirectories } from './directory-reader';
import type { Ed25519PublicJwk } from './key';
import { REQUEST_SIGNATURE_TAG } from './message-signature';
import { parseDictionary, parseItem, type InnerList, type Item, type Member } from './structured-fields';

/** Header caps, in characters. Refused past them, never cut. */
export const MAX_SIGNATURE_INPUT_CHARS = 4096;
/** Room for an ML-DSA signature beside the Ed25519 one, which some agents already send. */
export const MAX_SIGNATURE_CHARS = 8192;
export const MAX_SIGNATURE_AGENT_CHARS = 2048;

/** The draft's recommended ceiling. A longer-lived signature is a standing credential, not an identity check. */
export const MAX_WINDOW_SECONDS = 24 * 60 * 60;
/** How far ahead of ours a signer's clock may run. */
export const CLOCK_SKEW_SECONDS = 60;

const KEYID = /^[A-Za-z0-9_-]{43}$/;
/** What a component value may carry; anything else could forge a line of the signature base. */
const PRINTABLE = /^[\x20-\x7e]*$/;
const FIELD_NAME = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;

export type InvalidReason =
    | 'malformed'
    | 'expired'
    | 'not_yet_valid'
    | 'authority_not_covered'
    | 'agent_not_covered'
    | 'component_missing'
    | 'signature_mismatch';

export type UnverifiedReason =
    | 'no_directory'
    | 'directory_url_refused'
    | 'directory_unavailable'
    | 'unknown_key'
    | 'unsupported_algorithm'
    | 'unsupported_component'
    | 'window_too_long'
    | 'several_signatures';

/** Who signed: the pair, never the key alone. */
export interface SignedAgent {
    /** `https://<operator host>`, the origin its key directory is published on. */
    readonly directoryOrigin: string;
    readonly directoryUrl: string;
    readonly keyid: string;
}

export type SignedRequestVerdict =
    | { readonly outcome: 'unsigned' }
    | { readonly outcome: 'invalid'; readonly reason: InvalidReason }
    | { readonly outcome: 'unverified'; readonly reason: UnverifiedReason }
    | { readonly outcome: 'verified'; readonly agent: SignedAgent };

/** The request as a verifier needs it. `header` returns the combined field value, or null. */
export interface IncomingRequest {
    readonly method: string;
    /** The absolute path, `/` at least. */
    readonly path: string;
    /** `?…` as sent, `''` for none, `null` when the caller cannot say exactly. */
    readonly search: string | null;
    readonly header: (name: string) => string | null;
}

export interface VerificationContext {
    /** The operator's own authority (`directoryAuthorityFrom(APP_URL)`). */
    readonly authority: string;
    /** Seconds since the epoch. */
    readonly now: number;
}

/** A request whose every key-free check has passed: only the key is missing. */
export interface SignedRequestCandidate {
    readonly outcome: 'candidate';
    readonly directoryUrl: string;
    readonly directoryOrigin: string;
    readonly keyid: string;
    /** The RFC 9421 signature base, exactly as the signer must have built it. */
    readonly base: string;
    readonly signature: Buffer;
}

const invalid = (reason: InvalidReason) => ({ outcome: 'invalid', reason }) as const;
const unverified = (reason: UnverifiedReason) => ({ outcome: 'unverified', reason }) as const;

function stringParam(params: InnerList['params'], name: string): string | null {
    const p = params.get(name);
    return p?.type === 'string' ? p.value : null;
}

function integerParam(params: InnerList['params'], name: string): number | null {
    const p = params.get(name);
    return p?.type === 'integer' ? p.value : null;
}

/** RFC 9421 §2.2 derived components this verifier can state exactly. */
function derivedValue(name: string, request: IncomingRequest, authority: string): string | null {
    const { method, path, search } = request;
    switch (name) {
        case '@method':
            return method;
        case '@authority':
            return authority;
        case '@scheme':
            return 'https';
        case '@path':
            return path;
        case '@target-uri':
            return search === null ? null : `https://${authority}${path}${search}`;
        case '@request-target':
            return search === null ? null : `${path}${search}`;
        case '@query':
            return search === null ? null : search || '?';
        default:
            return null;
    }
}

/** The two `Signature-Agent` forms on the wire: the legacy bare String, and the draft's Dictionary. */
type AgentHeader =
    | { readonly form: 'string'; readonly url: string }
    | { readonly form: 'dictionary'; readonly members: ReadonlyMap<string, Member> };

function readAgentHeader(raw: string): AgentHeader | null {
    const item = parseItem(raw, MAX_SIGNATURE_AGENT_CHARS);
    if (item?.value.type === 'string') return { form: 'string', url: item.value.value };
    const members = parseDictionary(raw, MAX_SIGNATURE_AGENT_CHARS);
    return members && members.size > 0 ? { form: 'dictionary', members } : null;
}

interface CoveredAgent {
    readonly url: string;
    readonly line: string;
}

/** The agent a component identifier covers, or null when it covers none. */
function coveredAgent(component: Item, header: AgentHeader, rawHeader: string): CoveredAgent | null {
    if (header.form === 'string') {
        // RFC 9421 §2.1: the field value as received, surrounding whitespace removed.
        return component.params.size === 0 ? { url: header.url, line: rawHeader.trim() } : null;
    }
    const key = stringParam(component.params, 'key');
    if (key === null || component.params.size !== 1) return null;
    const member = header.members.get(key);
    if (member?.kind !== 'item' || member.value.type !== 'string') return null;
    return { url: member.value.value, line: member.raw };
}

/**
 * Everything that can be decided without a key. Synchronous, and holding no
 * reader: a request that stops here has caused no fetch.
 */
export function prepareSignedRequest(
    request: IncomingRequest,
    ctx: VerificationContext,
): SignedRequestVerdict | SignedRequestCandidate {
    const rawInput = request.header('signature-input');
    const rawSignature = request.header('signature');
    if (rawInput === null && rawSignature === null) return { outcome: 'unsigned' };
    if (rawInput === null || rawSignature === null) return invalid('malformed');

    const inputs = parseDictionary(rawInput, MAX_SIGNATURE_INPUT_CHARS);
    if (!inputs) return invalid('malformed');

    // A signature made for some other purpose is not a Web Bot Auth claim.
    const tagged = [...inputs].filter(
        (entry): entry is [string, InnerList] =>
            entry[1].kind === 'inner-list' && stringParam(entry[1].params, 'tag') === REQUEST_SIGNATURE_TAG,
    );
    if (tagged.length === 0) return { outcome: 'unsigned' };

    // `alg` is optional and informative: a signature under another algorithm is
    // set aside here, and a key of another type never leaves the directory reader.
    const judgeable = tagged.filter(([, m]) => !m.params.has('alg') || stringParam(m.params, 'alg') === 'ed25519');
    if (judgeable.length === 0) return unverified('unsupported_algorithm');
    if (judgeable.length > 1) return unverified('several_signatures');
    const [label, member] = judgeable[0];

    const keyid = stringParam(member.params, 'keyid');
    const created = integerParam(member.params, 'created');
    const expires = integerParam(member.params, 'expires');
    if (keyid === null || !KEYID.test(keyid) || created === null || expires === null || expires <= created) {
        return invalid('malformed');
    }
    if (expires <= ctx.now) return invalid('expired');
    if (created > ctx.now + CLOCK_SKEW_SECONDS) return invalid('not_yet_valid');
    if (expires - created > MAX_WINDOW_SECONDS) return unverified('window_too_long');

    const signature = parseDictionary(rawSignature, MAX_SIGNATURE_CHARS)?.get(label);
    if (signature?.kind !== 'item' || signature.value.type !== 'bytes' || signature.value.value.length !== 64) {
        return invalid('malformed');
    }

    const rawAgent = request.header('signature-agent');
    const agentHeader = rawAgent === null ? null : readAgentHeader(rawAgent);
    if (rawAgent !== null && !agentHeader) return invalid('malformed');

    const lines: string[] = [];
    const seen = new Set<string>();
    let coversAuthority = false;
    let agent: CoveredAgent | null = null;
    for (const component of member.items) {
        if (component.value.type !== 'string' || seen.has(component.raw)) return invalid('malformed');
        seen.add(component.raw);
        const name = component.value.value;

        let value: string | null;
        if (name === 'signature-agent' && agentHeader && rawAgent !== null) {
            const covered = coveredAgent(component, agentHeader, rawAgent);
            if (!covered || agent) return unverified('unsupported_component');
            agent = covered;
            value = covered.line;
        } else if (component.params.size > 0) {
            return unverified('unsupported_component');
        } else if (name.startsWith('@')) {
            value = derivedValue(name, request, ctx.authority);
            if (value === null) return unverified('unsupported_component');
            coversAuthority ||= name === '@authority' || name === '@target-uri';
        } else {
            if (!FIELD_NAME.test(name)) return invalid('malformed');
            value = request.header(name)?.trim() ?? null;
            if (value === null) return invalid('component_missing');
        }
        if (!PRINTABLE.test(value)) return invalid('malformed');
        lines.push(`${component.raw}: ${value}`);
    }
    // Without the authority a signature made for any other site verifies here.
    if (!coversAuthority) return invalid('authority_not_covered');
    if (rawAgent === null) return unverified('no_directory');
    // Without the agent, anybody could re-send somebody's signature beside their
    // own directory listing a copy of that somebody's public key.
    if (!agent) return invalid('agent_not_covered');

    const directory = directoryUrlFrom(agent.url);
    if (!directory) return unverified('directory_url_refused');

    lines.push(`"@signature-params": ${member.raw}`);
    return {
        outcome: 'candidate',
        directoryUrl: directory.url,
        directoryOrigin: directory.origin,
        keyid,
        base: lines.join('\n'),
        signature: signature.value.value,
    };
}

/** Read the named directory and check the signature. Never rejects. */
export async function settleSignedRequest(
    candidate: SignedRequestCandidate,
    directories: KeyDirectories,
): Promise<SignedRequestVerdict> {
    const { directoryUrl, directoryOrigin, keyid } = candidate;
    const directory = await directories.read(directoryUrl, { keyid });
    if (!directory.ok) return unverified('directory_unavailable');
    const key = directory.keys.get(keyid);
    if (!key) return unverified('unknown_key');
    if (!holds(candidate, key)) return invalid('signature_mismatch');
    return { outcome: 'verified', agent: { directoryOrigin, directoryUrl, keyid } };
}

function holds(candidate: SignedRequestCandidate, jwk: Ed25519PublicJwk): boolean {
    try {
        const key = createPublicKey({ key: { ...jwk }, format: 'jwk' });
        return verify(null, Buffer.from(candidate.base, 'utf8'), key, candidate.signature);
    } catch {
        return false;
    }
}

/** Both halves, for a caller that may wait. A public page prepares, answers, and settles afterwards. */
export async function verifySignedRequest(
    request: IncomingRequest,
    ctx: VerificationContext & { readonly directories: KeyDirectories },
): Promise<SignedRequestVerdict> {
    const prepared = prepareSignedRequest(request, ctx);
    return prepared.outcome === 'candidate' ? settleSignedRequest(prepared, ctx.directories) : prepared;
}
