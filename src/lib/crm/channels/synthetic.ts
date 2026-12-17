/**
 * The SYNTHETIC channel provider (Inflect Business P08.1): answers in process,
 * so CRM's mailbox and calendar work can be built and tested with no provider,
 * no network and no sub-processor. It grants what it is asked for and keeps
 * nothing of its own: the token it issues names the scopes it granted, so a
 * probe can say what a grant still allows.
 *
 * Fixtures choose its behaviour by the address's `+tag` (the part after `+`
 * in the local part):
 *   - `+refuse`      authorize answers REFUSED
 *   - `+unavailable` every call answers UNAVAILABLE
 *   - `+timeout`     every call answers TIMEOUT
 *   - `+revoked`     authorize grants, and a probe answers GRANT_REVOKED
 * Any other address is granted.
 */
import { randomBytes } from 'crypto';
import {
    CRM_CHANNEL_SCOPES,
    type ChannelAdapter,
    type ChannelFailure,
    type ChannelResult,
    type CrmChannelScope,
} from './contract';

const TOKEN_PREFIX = 'syn1.';
const SCOPE_SET = new Set<string>(CRM_CHANNEL_SCOPES);

/** The fixture behaviour an address asks for, if any. */
export function syntheticTag(address: string): string | null {
    const local = address.split('@')[0] ?? '';
    const plus = local.indexOf('+');
    return plus >= 0 ? local.slice(plus + 1).toLowerCase() : null;
}

function failureForTag(tag: string | null): ChannelFailure | null {
    if (tag === 'unavailable') return 'UNAVAILABLE';
    if (tag === 'timeout') return 'TIMEOUT';
    return null;
}

/** A token naming the scopes granted and the behaviour asked for, with a random part. */
function issueToken(scopes: readonly CrmChannelScope[], tag: string | null): string {
    const payload = Buffer.from(JSON.stringify({ s: scopes, t: tag }), 'utf8').toString('base64url');
    return `${TOKEN_PREFIX}${payload}.${randomBytes(18).toString('base64url')}`;
}

/** The scopes and tag a synthetic token carries, or null when it is not one. */
export function readSyntheticToken(token: string): { scopes: CrmChannelScope[]; tag: string | null } | null {
    if (!token.startsWith(TOKEN_PREFIX)) return null;
    const [payload] = token.slice(TOKEN_PREFIX.length).split('.');
    try {
        const parsed = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as unknown;
        if (typeof parsed !== 'object' || parsed === null) return null;
        const { s, t } = parsed as { s?: unknown; t?: unknown };
        if (!Array.isArray(s) || !s.every((x) => typeof x === 'string' && SCOPE_SET.has(x))) return null;
        if (t !== null && typeof t !== 'string') return null;
        return { scopes: s as CrmChannelScope[], tag: t };
    } catch {
        return null;
    }
}

export const syntheticChannelAdapter: ChannelAdapter = {
    async authorize({ address, scopes }): Promise<ChannelResult<{ token: string; scopes: CrmChannelScope[] }>> {
        const tag = syntheticTag(address);
        const failure = failureForTag(tag);
        if (failure) return { ok: false, failure };
        if (tag === 'refuse') return { ok: false, failure: 'REFUSED' };
        const granted = [...new Set(scopes)];
        return { ok: true, value: { token: issueToken(granted, tag), scopes: granted } };
    },
    async revoke(token): Promise<ChannelResult<null>> {
        const read = readSyntheticToken(token);
        if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
        const failure = failureForTag(read.tag);
        if (failure) return { ok: false, failure };
        return { ok: true, value: null };
    },
    async probe(token): Promise<ChannelResult<{ scopes: CrmChannelScope[] }>> {
        const read = readSyntheticToken(token);
        if (!read) return { ok: false, failure: 'UNEXPECTED_SHAPE' };
        const failure = failureForTag(read.tag);
        if (failure) return { ok: false, failure };
        if (read.tag === 'revoked') return { ok: false, failure: 'GRANT_REVOKED' };
        return { ok: true, value: { scopes: read.scopes } };
    },
};
