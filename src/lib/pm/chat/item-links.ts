/**
 * Which links the PM module previews in Slack (Islestone module A38c;
 * Islestone's `src/lib/chat/item-links.ts`, sub-phase 5.4a, same licensor; its
 * owner decision 708): a work item's page on the deployment's own origin,
 * `/t/<slug>/pm/work-items/<key>`, with nothing after the key but a query or a
 * fragment. No other page is previewed, and no link to another workspace. Pure.
 */
const PATH = /^\/t\/([a-z0-9-]{1,80})\/pm\/work-items\/([A-Za-z][A-Za-z0-9]{1,9}-[0-9]{1,10})\/?$/;

/** At most this many links of one message are previewed (Slack names up to twenty). */
export const PREVIEW_LINKS_MAX = 5;

/** The item a URL names, when it is a work item's page on `origin`; null otherwise. */
export function previewableItemLink(raw: string, origin: string | null): { tenantSlug: string; key: string } | null {
    if (!origin) return null;
    let url: URL;
    try {
        url = new URL(raw);
        if (url.origin !== new URL(origin).origin) return null;
    } catch {
        return null;
    }
    if (url.username || url.password) return null;
    const named = PATH.exec(url.pathname);
    return named ? { tenantSlug: named[1], key: named[2].toUpperCase() } : null;
}

/** The links of one message that name this workspace's work items, each once, at most five. */
export function previewLinksOf(urls: readonly string[], tenantSlug: string, origin: string | null): string[] {
    return [...new Set(urls)].filter((url) => previewableItemLink(url, origin)?.tenantSlug === tenantSlug).slice(0, PREVIEW_LINKS_MAX);
}
