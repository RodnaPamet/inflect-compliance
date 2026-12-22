/**
 * What a public link may be called in a log line, a span, a metric label or
 * an error report: its template, never its address.
 *
 * Several public surfaces are opened by holding the link: an audit share, an
 * invitation, a quote document, a booking. The secret is a segment of the
 * path, only its hash is stored, and it opens the page for as long as the link
 * lives. So whatever records a request asks this module what to call it.
 *
 * Pure and free of Node imports: the Edge middleware and the browser beacon
 * read it too.
 */

/**
 * Paths whose NEXT segment is the secret, with the literal pages that sit
 * beside it and are not. An unknown segment under one of these is taken for a
 * secret: a literal page added without being listed loses its label, which is
 * the safe direction.
 *
 * A new public link route goes here.
 * `tests/unit/observability/link-secrets-never-recorded.test.ts` derives the
 * routes from disk and fails for one that is not covered.
 */
const CAPABILITY_PARENTS: ReadonlyMap<string, readonly string[]> = new Map<string, readonly string[]>([
    ['/audit/shared', []],
    ['/api/audit/shared', []],
    ['/invite', ['org', 'result']],
    ['/invite/org', []],
    ['/api/invites', []],
    ['/api/org/invite', []],
    ['/crm-booking', []],
    ['/api/crm-booking', []],
    ['/api/crm-intake', []],
    ['/api/crm-quote-document', []],
    ['/api/trust/download', []],
]);

/** Is `segment`, directly under `parent`, the secret of a public link? */
export function isCapabilitySegment(parent: string, segment: string): boolean {
    const literals = CAPABILITY_PARENTS.get(parent);
    return literals !== undefined && !literals.includes(segment);
}

function decoded(segment: string): string {
    try {
        return decodeURIComponent(segment);
    } catch {
        return segment;
    }
}

/**
 * The path with a link's secret replaced by `[token]`, and every other segment
 * as it was requested. The parent is compared decoded and without empty
 * segments, so another spelling of the same path is recognised too.
 */
export function capabilityRoute(pathname: string): string {
    let parent = '';
    return pathname
        .split('/')
        .map((segment) => {
            if (segment === '') return segment;
            const name = decoded(segment);
            const secret = isCapabilitySegment(parent, name);
            parent += `/${secret ? '[token]' : name}`;
            return secret ? '[token]' : segment;
        })
        .join('/');
}

/** An absolute or root-relative URL as its origin and templated path; the query and the fragment are dropped. */
export function capabilityUrl(url: string): string {
    const [, origin = '', pathname] = /^([a-z][a-z0-9+.-]*:\/\/[^/?#]*)?([^?#]*)/i.exec(url) ?? ['', '', ''];
    return `${origin}${capabilityRoute(pathname)}`;
}

const IS_URL = /^(?:\/|https?:\/\/)/i;

/** A span name or similar short text (`GET /path`, `fetch GET https://…`) with each URL in it reduced. */
export function withoutLinkSecrets(text: string): string {
    if (!text.includes('/')) return text;
    return text
        .split(' ')
        .map((part) => (IS_URL.test(part) ? capabilityUrl(part) : part))
        .join(' ');
}

/** Attributes that hold nothing but a query string or a fragment. */
const QUERY_ATTRIBUTES = ['url.query', 'url.fragment', 'http.query', 'http.fragment'] as const;

/**
 * Reduce every URL among a span's attributes, in place. Asked of each string
 * rather than of a list of names, because the framework and the SDKs choose
 * the names and change them.
 */
export function stripLinkSecrets(attributes: Record<string, unknown>): void {
    for (const key of QUERY_ATTRIBUTES) delete attributes[key];
    for (const [key, value] of Object.entries(attributes)) {
        if (typeof value === 'string') attributes[key] = withoutLinkSecrets(value);
    }
}
