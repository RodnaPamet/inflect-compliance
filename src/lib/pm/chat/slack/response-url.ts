/**
 * Slack's `response_url`, the one address of a payload the PM module calls
 * (Islestone module A38c; Islestone's `src/lib/chat/slack/response-url.ts`,
 * sub-phase 5.4a, same licensor). A message's menu and a slash command carry one
 * that answers the person privately. It is the payload's value, so it is held to
 * one shape before it is called: https, exactly `hooks.slack.com`, no
 * credentials, port, query or fragment, a path under `/actions/` or
 * `/commands/`, at most 512 characters. Pure.
 */
const PATH = /^\/(?:actions|commands)\/[A-Za-z0-9_/-]{1,400}$/;

export function isTrustedSlackResponseUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string' || raw.length > 512) return false;
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return false;
    }
    return url.origin === 'https://hooks.slack.com' && !url.username && !url.password && !url.search && !url.hash && PATH.test(url.pathname);
}
