/**
 * Where "back" goes — as a pure function, deliberately.
 *
 * This logic used to live inline in `BackAffordance`, which made it
 * unreachable from a test. The guard that was supposed to cover it
 * (`tests/guards/rq4-back-link-fixes.test.ts`) therefore asserted
 * `expect(source).toMatch(/referrerIsSibling/)` — it checked that an
 * IDENTIFIER APPEARED IN THE FILE. A test like that cannot fail when the
 * behaviour is wrong, and it did not: a whole class of circular back links
 * shipped underneath it.
 *
 * So the resolution is pure and exported, and the guard drives it over every
 * (page, referrer) pair rather than reading the source.
 *
 * ORDER OF PREFERENCE:
 *   1. an explicit override
 *   2. the referrer — the page you actually came from — unless it would take
 *      you sideways (sibling) or downwards (descendant)
 *   3. the IA-canonical parent, where this workspace is offered it
 *   4. where it is not: the nearest place of the page's own trail that is
 *      offered, then the nearest parent above it that is. A guest of a project
 *      is not offered the workspace's pages, and is offered the project's
 *   5. nothing, in which case the caller renders no link at all, which is
 *      the documented contract: better no back link than a descending one.
 */
import {
    resolveCanonicalParent,
    referrerIsDescendant,
    type BackLabelKey,
} from '@/lib/nav/canonical-parents';

/** A resolved, display-ready destination: where back goes and what it says. */
export interface BackDestination {
    href: string;
    /** Already localised — the caller renders it into "Back to {label}". */
    label: string;
}

export interface BackDestinationInput {
    /** The page currently rendered, tenant-prefixed. */
    pathname: string;
    /** The in-tenant path the user navigated from, or null. */
    referrer: string | null;
    tenantSlug: string | null;
    /** Explicit destination, wins over everything. */
    override?: BackDestination;
    /** When true, no canonical fallback — referrer or nothing. */
    noFallback?: boolean;
    /** Produces the label for a referrer-derived destination. */
    labelFor: (pathname: string) => string;
    /** Localises a canonical parent's message key. */
    labelForKey: (key: BackLabelKey) => string;
    /**
     * Whether this workspace is offered a page. A parent it is not offered (the
     * agent register, to a workspace without compliance) would only send the
     * reader somewhere else. Absent, every page is.
     */
    offers?: ((href: string) => boolean) | null;
    /** The page's own trail, the farthest first: the places above it that it names itself. */
    trail?: ReadonlyArray<BackDestination>;
}

export function resolveBackDestination({
    pathname,
    referrer,
    tenantSlug,
    override,
    noFallback,
    labelFor,
    labelForKey,
    offers,
    trail = [],
}: BackDestinationInput): BackDestination | null {
    if (override) return override;
    if (!tenantSlug) return null;

    const canonical = noFallback
        ? null
        : resolveCanonicalParent(pathname, tenantSlug);

    // Sideways: both pages share a canonical parent (stepping /assets/A ->
    // /assets/B). Go to the shared parent instead of back to the sibling.
    const referrerIsSibling =
        referrer != null &&
        canonical != null &&
        resolveCanonicalParent(referrer, tenantSlug)?.href === canonical.href;

    // Downwards: the referrer sits below this page in the IA. NOT gated on
    // `canonical != null` — the sibling check above is, which is why the two
    // `noFallback` pages have only one live guard today. This one stays live
    // there too.
    const referrerDescends =
        referrer != null && referrerIsDescendant(referrer, pathname, tenantSlug);

    if (
        referrer &&
        referrer !== pathname &&
        // The parent itself: the same place, and the parent's own name is the
        // exact one (a referrer is named by its first segment: "Admin").
        referrer !== canonical?.href &&
        !referrerIsSibling &&
        !referrerDescends
    ) {
        return { href: referrer, label: labelFor(referrer) };
    }
    const offered = (href: string) => offers?.(href) ?? true;
    if (!canonical) return null;
    if (!offered(canonical.href)) {
        const own = trail.filter((place) => offered(place.href)).at(-1);
        if (own) return own;
    }
    // Upwards from the parent; the map holds no circle (`back-affordance-no-cycles`).
    for (let up: typeof canonical | null = canonical; up; up = resolveCanonicalParent(up.href, tenantSlug)) {
        if (offered(up.href)) return { href: up.href, label: labelForKey(up.labelKey) };
    }
    return null;
}
