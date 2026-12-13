/**
 * Whether Inflect sends replies to Teams and Outlook messages (Agent 365 Step
 * 6c, #6341).
 *
 * FALSE, and a plain literal on purpose: owner decision 2026-12-13, "build it,
 * switched off", until a Frontier tenant proves the exchange and the reply
 * live. While it is false the `agent-365-message-reply` job asks for no token
 * and opens no socket: it settles every queued reply HELD
 * (`REPLIES_NOT_ACTIVE`). Turning it on is a reviewed one-line diff, never an
 * environment variable or a tenant setting, and this module imports nothing so
 * a test can replace it alone.
 *
 * @module app-layer/integrations/providers/microsoft-agent-365/reply-activation
 */
export const AGENT365_REPLIES_ACTIVE = false;

/**
 * The switch, read through a call so the sweep's check does not read as a
 * constant condition to static analysis: it is a deliberate brake, and the
 * day it is turned on the check must still be there.
 */
export function agent365RepliesActive(): boolean {
    return AGENT365_REPLIES_ACTIVE;
}
