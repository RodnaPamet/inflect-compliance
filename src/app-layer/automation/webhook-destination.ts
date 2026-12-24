/**
 * Where a WEBHOOK rule posts, and the headers it sends: sealed at rest, masked
 * everywhere else.
 *
 * `actionConfigJson` is a plain JSON column that every member who can read a
 * rule is sent, so it holds the masked form only (`webhook-mask.ts`). The real
 * address and header values are one JSON string in
 * `AutomationRule.webhookDestinationEncrypted`, which the Epic B extension
 * encrypts on write and decrypts on read, like the signing key beside it.
 *
 *   - {@link resolveWebhookDestinationWrite} decides what a create or an update
 *     stores. A value sent back masked keeps what is stored.
 *   - {@link openWebhookConfig} gives the executor the real values.
 *
 * A rule written before the column existed keeps its values in the JSON. It
 * still fires and is masked on read; its next edit, or the daily sweep in
 * `webhook-backfill.ts`, seals it.
 */
import { badRequest } from '@/lib/errors/types';
import { WEBHOOK_MASK, carriesMask, maskActionConfig, maskWebhookUrl } from '@/lib/automation/webhook-mask';
import type { WebhookActionConfig } from './types';

type WebhookRuleLike = {
    actionType?: string;
    actionConfigJson?: unknown;
    webhookDestinationEncrypted?: string | null;
};

const asRecord = (value: unknown): Record<string, unknown> =>
    value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const headersOf = (value: unknown): Record<string, string> | undefined => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    return Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
};

const originOf = (raw: string | undefined): string | null => {
    try {
        return raw === undefined ? null : new URL(raw).origin;
    } catch {
        return null;
    }
};

/**
 * A stored rule's webhook settings with their real values, or null when they
 * cannot be read: a sealed value that does not open, or a masked value with
 * nothing sealed behind it. A caller that is about to send refuses on null; the
 * masked form is never an address to post to.
 */
export function openWebhookConfig(rule: WebhookRuleLike): Partial<WebhookActionConfig> | null {
    const config = asRecord(rule.actionConfigJson);
    const method = config.method as WebhookActionConfig['method'] | undefined;
    let url = config.url;
    let headers = headersOf(config.headers);

    if (rule.webhookDestinationEncrypted) {
        let sealed: Record<string, unknown>;
        try {
            sealed = asRecord(JSON.parse(rule.webhookDestinationEncrypted));
        } catch {
            return null;
        }
        const sealedUrl = typeof sealed.url === 'string' ? sealed.url : undefined;
        const sealedHeaders = headersOf(sealed.headers);
        // The JSON column holds a real value only when a build that does not
        // know the sealed column wrote it, so a real value there is the newer
        // one. A mask stands for the sealed value of the same address or name.
        if (typeof url !== 'string') {
            url = sealedUrl;
            headers = sealedHeaders;
        } else {
            if (carriesMask(url)) {
                if (sealedUrl === undefined || url !== maskWebhookUrl(sealedUrl)) return null;
                url = sealedUrl;
            }
            const sameHost = originOf(url as string) !== null && originOf(url as string) === originOf(sealedUrl);
            headers = headers && Object.fromEntries(
                Object.entries(headers).map(([name, value]) => [
                    name,
                    carriesMask(value) && sameHost ? (sealedHeaders?.[name] ?? value) : value,
                ]),
            );
        }
    }
    if (typeof url === 'string' && carriesMask(url)) return null;
    if (Object.values(headers ?? {}).some(carriesMask)) return null;
    return {
        ...(typeof url === 'string' ? { url } : {}),
        ...(method ? { method } : {}),
        ...(headers ? { headers } : {}),
    };
}

/**
 * A WEBHOOK rule whose address or header values are in the JSON column: one
 * written before the sealed column existed, or since then by a build that does
 * not know it. A sealed address that is only an origin reads the same masked.
 */
export function isUnsealedWebhook(rule: WebhookRuleLike): boolean {
    const config = asRecord(rule.actionConfigJson);
    if (Object.values(headersOf(config.headers) ?? {}).some((v) => !carriesMask(v))) return true;
    if (typeof config.url !== 'string' || carriesMask(config.url)) return false;
    return !rule.webhookDestinationEncrypted || maskWebhookUrl(config.url) !== config.url;
}

export interface WebhookDestinationWrite {
    /** What to store as the config: masked for a WEBHOOK, as given otherwise. */
    config: unknown;
    /**
     * What to write to `webhookDestinationEncrypted`: a string or `null` to
     * write, `undefined` to leave the column as it is.
     */
    destination: string | null | undefined;
}

export function resolveWebhookDestinationWrite(input: {
    /** The action type the rule will have after this write. */
    effectiveActionType: string;
    /** The config this write stores; `undefined` when it stores none. */
    incomingConfig: unknown;
    /** The stored row, on an update. */
    existing?: WebhookRuleLike | null;
}): WebhookDestinationWrite {
    const { incomingConfig, existing } = input;

    // A rule that is not a WEBHOOK posts nowhere, so it keeps no address.
    if (input.effectiveActionType !== 'WEBHOOK') {
        return { config: incomingConfig, destination: existing?.webhookDestinationEncrypted ? null : undefined };
    }
    if (incomingConfig === undefined) return { config: undefined, destination: undefined };

    const incoming = asRecord(incomingConfig);
    const stored = existing ? openWebhookConfig(existing) : null;

    let url = typeof incoming.url === 'string' ? incoming.url : undefined;
    if (url !== undefined && carriesMask(url)) {
        if (stored?.url === undefined || url !== maskWebhookUrl(stored.url)) {
            throw badRequest('Enter the full webhook address. The part shown as dots is stored and not displayed.');
        }
        url = stored.url;
    }

    const incomingHeaders = headersOf(incoming.headers);
    let headers: Record<string, string> | undefined;
    if (incomingHeaders) {
        // A stored header value goes only to the host it was entered for, so a
        // rule pointed somewhere else has to be given its values again.
        const sameHost = stored?.url !== undefined && originOf(url) !== null && originOf(url) === originOf(stored.url);
        const storedByName = new Map(
            Object.entries(stored?.headers ?? {}).map(([name, value]) => [name.toLowerCase(), value]),
        );
        headers = {};
        for (const [name, value] of Object.entries(incomingHeaders)) {
            if (!carriesMask(value)) {
                headers[name] = value;
                continue;
            }
            const kept = value === WEBHOOK_MASK && sameHost ? storedByName.get(name.toLowerCase()) : undefined;
            if (kept === undefined) {
                throw badRequest(
                    'Enter the header values again. A stored value is kept only for the same header and the same host.',
                );
            }
            headers[name] = kept;
        }
    }

    const real = { ...(url !== undefined ? { url } : {}), ...(headers ? { headers } : {}) };
    return {
        config: maskActionConfig('WEBHOOK', { ...real, method: incoming.method }),
        destination: Object.keys(real).length > 0 ? JSON.stringify(real) : null,
    };
}
