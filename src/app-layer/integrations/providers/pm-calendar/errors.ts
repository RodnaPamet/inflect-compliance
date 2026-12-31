/**
 * The failure of a calendar provider that Platform's HTTP layer does not name
 * (Islestone module A18a; Islestone's `integrations/http-errors.ts`, sub-phase
 * 3.3b, same licensor). A refused credential, a throttle and a calendar that is
 * gone are Platform's (`IntegrationAuthError`, `IntegrationRateLimitedError`,
 * `CalendarGoneError`). The message carries the HTTP status only, never a
 * provider's body.
 */

/** A provider failure of one request: the status only. */
export class ProviderHttpError extends Error {
    constructor(readonly status: number) {
        super(`The calendar provider answered HTTP ${status}.`);
        this.name = 'ProviderHttpError';
    }
}
