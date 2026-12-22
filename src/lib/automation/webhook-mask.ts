/**
 * The masked form of a WEBHOOK rule's configuration.
 *
 * A webhook address often carries its credential in the path or the query, and
 * header values are credentials more often than not, so neither is shown: what
 * is left is the address's origin and the header names. This form is what the
 * JSON column stores, what every read returns and what the audit trail records;
 * the real values are in `AutomationRule.webhookDestinationEncrypted`
 * (`src/app-layer/automation/webhook-destination.ts`).
 *
 * Pure, with no server imports: the audit extension (`src/lib/prisma.ts`) and
 * the usecase layer read the same rule.
 */
export const WEBHOOK_MASK = '••••••••';

/** Does this value contain the mask, in either spelling a URL may carry it in? */
export function carriesMask(value: string): boolean {
    return value.includes(WEBHOOK_MASK) || value.toLowerCase().includes('%e2%80%a2');
}

/**
 * The origin of a web address, with the mask in place of everything after it.
 * An address that is only an origin is shown whole. Masking twice gives the
 * same answer as masking once.
 */
export function maskWebhookUrl(raw: string): string {
    let url: URL;
    try {
        url = new URL(raw);
    } catch {
        return WEBHOOK_MASK;
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return WEBHOOK_MASK;
    const bare =
        (url.pathname === '' || url.pathname === '/') &&
        !url.search && !url.hash && !url.username && !url.password;
    return bare ? raw : `${url.origin}/${WEBHOOK_MASK}`;
}

/**
 * An action config as it may be stored, returned or recorded.
 *
 * Only WEBHOOK configs are touched; an unknown action type is treated as one,
 * so a caller that cannot say errs towards masking. The result holds the
 * members a webhook has and no other, because an unrecognised member of a
 * webhook's config is as likely to be a credential as a recognised one.
 */
export function maskActionConfig<T>(actionType: unknown, config: T): T {
    if (typeof actionType === 'string' && actionType !== 'WEBHOOK') return config;
    if (!config || typeof config !== 'object' || Array.isArray(config)) return config;
    const c = config as Record<string, unknown>;
    if (actionType !== 'WEBHOOK' && !('url' in c) && !('headers' in c) && !('secretRef' in c)) return config;
    const out: Record<string, unknown> = {};
    if (c.url !== undefined) out.url = typeof c.url === 'string' ? maskWebhookUrl(c.url) : WEBHOOK_MASK;
    if (typeof c.method === 'string') out.method = c.method;
    if (c.headers && typeof c.headers === 'object' && !Array.isArray(c.headers)) {
        out.headers = Object.fromEntries(Object.keys(c.headers).map((name) => [name, WEBHOOK_MASK]));
    }
    return out as T;
}
