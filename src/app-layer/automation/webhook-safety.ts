/**
 * Webhook URL safety (SSRF guard) for automation WEBHOOK actions.
 *
 * A rule's webhook URL is operator-supplied, so without a guard any tenant
 * admin who can author a rule gets a server-side request-forgery primitive
 * against the host's internal network (cloud metadata, Redis, RFC-1918, …).
 *
 * Policy: https only, and the resolved host must be a public address —
 * EXCEPT on a self-hosted deployment with a CIDR allowlist configured, where
 * the named ranges become reachable while cloud metadata and loopback stay
 * refused inside it (#3328, `@/lib/security/egress-allowlist`). Hosted
 * Inflect is unaffected: the allowlist is inert unless
 * `getBillingMode() === 'SELFHOSTED'`.
 *
 * The
 * literal-host check below blocks the obvious cases synchronously; callers
 * should use `safeFetch` (or `assertPublicAddress`) which additionally
 * resolve DNS and re-check EVERY resolved address to defeat hostnames that
 * point at private space (DNS rebinding).
 */

import { promises as dnsPromises } from 'node:dns';
// `fetch` is imported from undici alongside `Agent` deliberately — see the
// version-coupling note on `safeFetch`. Using the global `fetch` here pairs an
// npm-undici dispatcher with Node's BUNDLED undici, and the two are only
// compatible while their dispatcher-handler interfaces happen to match.
import { Agent, fetch as undiciFetch } from 'undici';

import { inCidr, parseAddress, parseCidr, type Cidr } from '@/lib/security/cidr';
import { egressAllowlistActive, privateEgressAllowed } from '@/lib/security/egress-allowlist';

/**
 * Every range no public service answers on, as the address it is and never as
 * the text it was written in: a name that starts with `fc` or `fd`
 * (`fcm.googleapis.com`) is no address, and `::ffff:7f00:1` is loopback.
 */
const PRIVATE_RANGES: readonly Cidr[] = [
    '0.0.0.0/8',
    '10.0.0.0/8',
    '100.64.0.0/10', // CGNAT
    '127.0.0.0/8',
    '169.254.0.0/16', // link-local incl. cloud metadata 169.254.169.254
    '172.16.0.0/12',
    '192.0.0.0/24', // IETF protocol assignments; a cloud's metadata lives here too
    '192.168.0.0/16',
    '198.18.0.0/15', // benchmarking
    '224.0.0.0/4', // multicast
    '240.0.0.0/4', // reserved, and broadcast
    '::/128',
    '::1/128',
    '64:ff9b:1::/48', // a network's own NAT64
    'fc00::/7', // ULA
    'fe80::/10', // link-local
    'fec0::/10', // the old site-local
    'ff00::/8', // multicast
].map(range);

/** The IPv6 ranges whose addresses carry an IPv4 one, and the byte it starts at. The destination is that address. */
const CARRIES_V4: ReadonlyArray<readonly [Cidr, number]> = [
    [range('::/96'), 12], // IPv4-compatible
    [range('::ffff:0:0/96'), 12], // IPv4-mapped
    [range('64:ff9b::/96'), 12], // NAT64
    [range('2002::/16'), 2], // 6to4
];

/** A range of the lists above. One that does not parse would silently admit what it names, so it throws at load. */
function range(text: string): Cidr {
    const parsed = parseCidr(text);
    if (parsed === null) throw new Error(`webhook-safety: bad built-in range ${text}`);
    return parsed;
}

/** True for a raw IP literal (v4/v6) that is private / loopback / link-local, however it is written. A name is none. */
export function isPrivateAddress(host: string): boolean {
    const literal = host.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '');
    const bytes = parseAddress(literal);
    // Only an IPv6 literal holds a colon: one that cannot be read is refused.
    if (bytes === null) return literal.includes(':');
    if (PRIVATE_RANGES.some((r) => inCidr(bytes, r))) return true;
    return CARRIES_V4.some(([r, at]) => inCidr(bytes, r) && isPrivateAddress(bytes.slice(at, at + 4).join('.')));
}

const BLOCKED_HOSTNAMES = new Set([
    'localhost',
    'metadata',
    'metadata.google.internal',
]);

export interface WebhookUrlVerdict {
    ok: boolean;
    reason?: string;
    host?: string;
}

export interface EgressPolicy {
    /**
     * Public addresses only, WHATEVER the deployment allowlists (#3328).
     *
     * The self-hosted allowlist exists for a destination an administrator
     * configured. A URL chosen by an anonymous caller (the key directory a
     * signed request names) configured nothing, and must not become a way to
     * reach the operator's own network because that network was opened for
     * somebody else's integration. It only ever narrows.
     */
    readonly publicOnly?: boolean;
}

/**
 * Synchronous structural check: scheme + literal-host + obvious-name blocks.
 * Returns the host so the caller can DNS-resolve and re-check.
 */
export function checkWebhookUrl(rawUrl: string, policy: EgressPolicy = {}): WebhookUrlVerdict {
    let url: URL;
    try {
        url = new URL(rawUrl);
    } catch {
        return { ok: false, reason: 'malformed URL' };
    }
    if (url.protocol !== 'https:') {
        return { ok: false, reason: 'only https webhooks are allowed' };
    }
    const host = url.hostname.toLowerCase();
    // The NAMED blocks are unconditional. `metadata.google.internal` also ends
    // with `.internal`, so it must be caught here rather than by the suffix
    // rule below, which a self-hosted allowlist relaxes.
    if (BLOCKED_HOSTNAMES.has(host)) {
        return { ok: false, reason: `blocked host ${host}`, host };
    }
    // The SUFFIX rule is a name-shaped proxy for "this is probably internal",
    // and it is exactly what a self-hosted deployment needs to get past: a
    // customer's MCP server fronting a legacy app is plausibly
    // `mcp.corp.internal` (#3328). With an allowlist configured the question
    // becomes the address rather than the name — the host is resolved and
    // EVERY address checked below — which is a stronger test than the suffix,
    // not a weaker one. With no allowlist, nothing changes.
    if ((policy.publicOnly || !egressAllowlistActive()) && (host.endsWith('.local') || host.endsWith('.internal'))) {
        return { ok: false, reason: `blocked host ${host}`, host };
    }
    if (isPrivateAddress(host) && (policy.publicOnly || !privateEgressAllowed(host))) {
        return { ok: false, reason: `private address ${host}`, host };
    }
    return { ok: true, host };
}

/**
 * Thrown when a tenant-controlled URL fails the SSRF egress guard.
 *
 * `kind` separates the guard's refusals from a name the resolver could not
 * answer for. Both stop the request; they mean different things to whoever
 * reads the outcome. `REFUSED` is a decision about the destination (a scheme,
 * a host, a private address) and holds until the URL changes. `UNRESOLVED` is
 * DNS saying nothing, which may be a typo and may be a resolver having a bad
 * night, so the vendor monitor reports it as unreachable rather than blocked.
 */
export type SsrfBlockKind = 'REFUSED' | 'UNRESOLVED';

export class SsrfBlockedError extends Error {
    constructor(
        message: string,
        readonly kind: SsrfBlockKind = 'REFUSED',
    ) {
        super(message);
        this.name = 'SsrfBlockedError';
    }
}

/**
 * The host did not resolve, so no address was checked and none was refused.
 *
 * A subclass, so every existing `instanceof SsrfBlockedError` still refuses
 * it: nothing was sent, and a caller that does not care why keeps refusing.
 * A caller that DOES care — a client of an operator-run service, where a
 * stopped container is an NXDOMAIN on the Compose network and a resolver
 * hiccup is EAI_AGAIN — can tell "the service is not there right now" apart
 * from "the configured destination is forbidden", which is a configuration
 * fault and must not be treated as an outage.
 */
export class SsrfUnresolvableHostError extends SsrfBlockedError {
    constructor(readonly host: string) {
        super(`cannot resolve ${host}`, 'UNRESOLVED');
        this.name = 'SsrfUnresolvableHostError';
    }
}

export interface PublicAddressResult {
    url: URL;
    host: string;
    /** Every A/AAAA the host resolved to — all validated public. */
    addresses: { address: string; family: number }[];
}

/**
 * Full async SSRF guard: the synchronous `checkWebhookUrl` structural check
 * PLUS a DNS resolution of the host with EVERY resolved A/AAAA re-checked
 * against `isPrivateAddress`. Defeats DNS rebinding — a public hostname that
 * resolves into private / loopback / link-local / cloud-metadata space is
 * rejected. Throws `SsrfBlockedError` on any failure; returns the resolved
 * addresses so the caller can pin the connection (see `safeFetch`).
 */
export async function assertPublicAddress(rawUrl: string, policy: EgressPolicy = {}): Promise<PublicAddressResult> {
    const verdict = checkWebhookUrl(rawUrl, policy);
    if (!verdict.ok || !verdict.host) {
        throw new SsrfBlockedError(verdict.reason ?? 'blocked URL');
    }
    const { host } = verdict;
    let addresses: { address: string; family: number }[];
    try {
        addresses = await dnsPromises.lookup(host, { all: true });
    } catch {
        throw new SsrfUnresolvableHostError(host);
    }
    if (addresses.length === 0) {
        throw new SsrfUnresolvableHostError(host);
    }
    for (const a of addresses) {
        // Still EVERY address, and still at use time. The allowlist widens
        // which addresses are acceptable; it does not skip the re-resolution
        // that defeats DNS rebinding, and a name resolving to a private
        // address OUTSIDE the configured ranges is refused however public the
        // name looks. `privateEgressAllowed` is false for every failure mode
        // it has — hosted deployment, unset variable, unparseable entry,
        // metadata or loopback — so this reads as the original refusal
        // wherever the allowlist does not positively apply.
        if (isPrivateAddress(a.address) && (policy.publicOnly || !privateEgressAllowed(a.address))) {
            throw new SsrfBlockedError(`${host} resolves to private address ${a.address}`);
        }
    }
    return { url: new URL(rawUrl), host, addresses };
}

/**
 * Thrown when a guarded request is answered with a redirect.
 *
 * Separate from `SsrfBlockedError` so a caller (and an operator reading logs)
 * can tell "you configured a forbidden destination" apart from "your endpoint
 * redirects, which this client will not follow".
 */
export class RedirectNotAllowedError extends Error {
    constructor(
        readonly status: number,
        readonly location: string | null,
    ) {
        super(
            `Refusing to follow a ${status} redirect` +
                (location ? ` to ${location}` : '') +
                ' — configure the final URL directly.',
        );
        this.name = 'RedirectNotAllowedError';
    }
}

/**
 * SSRF-safe `fetch` for any tenant-controlled URL. Runs `assertPublicAddress`
 * (structural + DNS re-check of every resolved address), then PINS the
 * connection to those pre-validated IPs via an undici dispatcher whose
 * `lookup` returns only them — so DNS cannot change between the check and the
 * connect (TOCTOU). The original hostname is preserved for TLS SNI + cert
 * validation. Throws `SsrfBlockedError` if the URL is unsafe.
 *
 * ── Redirects are REFUSED, not followed ─────────────────────────────
 *
 * Without `redirect: 'manual'`, fetch follows up to 20 redirects while
 * `assertPublicAddress` had validated only the FIRST url — and the IP pin does
 * not survive a hop, because Node's `net.connect` skips `options.lookup` for
 * IP-literal hosts. So an attacker-controlled public endpoint answering
 *
 *     302 Location: http://169.254.169.254/latest/meta-data/
 *
 * reached cloud metadata with the scheme check, the host blocklist and the pin
 * all bypassed on the redirect leg.
 *
 * Refusing outright rather than re-validating each hop, deliberately:
 *
 *   • Re-validating would prove only that the NEXT host is public — not that
 *     it is a host the operator ever configured. This client POSTs signed
 *     audit batches and automation payloads; sending that body to a
 *     destination nobody entered is the thing worth preventing, and a
 *     per-hop public-address check does not prevent it.
 *   • A redirect on a POST endpoint is a misconfiguration signal, not a normal
 *     pattern. Surfacing it as an actionable error is better than silently
 *     re-pointing an integration.
 *
 * The cost is a behaviour change for any endpoint that relied on a redirect;
 * those get a clear `RedirectNotAllowedError` naming the target, so the fix is
 * to configure the final URL.
 */
export async function safeFetch(rawUrl: string, init?: RequestInit, policy: EgressPolicy = {}): Promise<Response> {
    const { addresses } = await assertPublicAddress(rawUrl, policy);
    const pinned = addresses.map((a) => ({
        address: a.address,
        family: (a.family === 6 ? 6 : 4) as 4 | 6,
    }));
    const dispatcher = new Agent({
        // Short-lived: this Agent serves only this one pinned request.
        keepAliveTimeout: 1,
        keepAliveMaxTimeout: 1,
        connect: {
            // undici calls lookup with `all: true` and expects an address list.
            lookup: (
                _hostname: string,
                _options: unknown,
                cb: (
                    err: NodeJS.ErrnoException | null,
                    addrs: { address: string; family: number }[],
                ) => void,
            ) => {
                cb(null, pinned);
            },
        },
    } as unknown as ConstructorParameters<typeof Agent>[0]);

    // undici's OWN fetch, not the global one. The dispatcher above comes from
    // the npm `undici` package; the global `fetch` is served by the undici
    // BUNDLED inside Node. Handing a dispatcher across that boundary only works
    // while the two versions' handler interfaces agree, and undici 8 changed
    // them — `fetch(url, { dispatcher })` against a v8 Agent on Node 22 throws
    // `TypeError: fetch failed` / `invalid onRequestStart method` for EVERY
    // request. Because this function is the egress path for signed audit-stream
    // batches and every automation webhook, that failure mode is silent at the
    // point of change and total at runtime: SIEM delivery stops and all webhook
    // actions fail. Sourcing both halves from the same package removes the
    // coupling entirely, so an undici major bump can no longer break egress.
    const res = (await undiciFetch(rawUrl, {
        ...init,
        // Callers MUST NOT be able to opt back in — a spread of `init` after
        // this would let a caller reinstate 'follow' and reopen the hole, so
        // it is applied last.
        redirect: 'manual',
        dispatcher,
    } as unknown as Parameters<typeof undiciFetch>[1])) as unknown as Response;

    if (res.status >= 300 && res.status < 400) {
        throw new RedirectNotAllowedError(res.status, res.headers.get('location'));
    }

    return res;
}
