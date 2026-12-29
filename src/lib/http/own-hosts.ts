/**
 * The host names this deployment serves the main product on, besides the one in
 * its configured URLs (`APP_URL`, `NEXTAUTH_URL`, `AUTH_URL`).
 *
 * WHY. The product moves from `app.inflect.bg` to `app.infleqt.io`
 * (docs/runbooks/app-domain-move.md). Both names reach the same app, before the
 * switch so the new one can be tried and after it because old links, API
 * clients and webhooks keep using the old one. The configured URLs name only
 * one of them, and three things must hold on the other as well: a sign-in ends
 * on the host whose cookies it set, a passkey is offered on the host it was
 * made on, and the collaboration server admits the page's origin.
 *
 * Exact names only, as `AUDIT_EDITION_HOSTS` is: a request's host is
 * caller-chosen, and an accepted one becomes a redirect address and an identity
 * provider's callback. The default holds both names, so neither the switch nor
 * its rollback needs this setting; each entry is a name the owner controls.
 *
 * Pure: the caller passes the setting, so `scripts/collab.ts` can use it too.
 */
import { normaliseHost } from '@/lib/edition/brand';

export const DEFAULT_APP_HOSTS: readonly string[] = ['app.inflect.bg', 'app.infleqt.io'];

/** Unset or blank, or no entry that is a plain host name: the default. */
export function parseAppHosts(raw: string | null | undefined): readonly string[] {
    const hosts = (raw ?? '')
        .split(',')
        .map((entry) => normaliseHost(entry))
        .filter((entry): entry is string => entry !== null);
    return hosts.length > 0 ? hosts : DEFAULT_APP_HOSTS;
}
