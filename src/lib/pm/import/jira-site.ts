/**
 * A Jira Cloud site's address (Islestone module A39c; Islestone's
 * `src/lib/import/jira-site.ts`, sub-phase 5.5b, same licensor; its owner
 * decisions 720 and 723). A workspace connects a site by its
 * `<name>.atlassian.net` host only: the host is checked against this pattern
 * before any request, so no address a person types can point an import at
 * another host (Jira Data Center and Server come in through their CSV export).
 * Client-safe and pure: the connect form and the server read the same rule.
 */

/** `<name>.atlassian.net`: a DNS label (lower-case letters, digits, hyphens; not starting with a hyphen) and Atlassian's cloud domain. */
export const JIRA_SITE_PATTERN = /^[a-z0-9][a-z0-9-]{0,62}\.atlassian\.net$/;

/**
 * The site's host from what a person typed: a bare host, or an https URL of
 * the site (its path dropped). `null` when it is not a Jira Cloud site.
 */
export function normaliseJiraSite(raw: string): string | null {
    const s = raw.trim().toLowerCase();
    if (!s || s.length > 255) return null;
    let host: string;
    if (s.includes('://')) {
        let u: URL;
        try {
            u = new URL(s);
        } catch {
            return null;
        }
        if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
        host = u.hostname;
    } else {
        host = s.replace(/\/.*$/, '');
    }
    return JIRA_SITE_PATTERN.test(host) ? host : null;
}

/** The address an issue is shown at in Jira, for "From Jira: ABC-12" (https only, the site's own host). */
export function jiraIssueUrl(site: string, key: string): string | null {
    if (!JIRA_SITE_PATTERN.test(site) || !/^[A-Z][A-Z0-9_]{0,63}-[1-9]\d{0,8}$/.test(key)) return null;
    return `https://${site}/browse/${key}`;
}
