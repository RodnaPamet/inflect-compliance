/**
 * Two failures of a calendar provider that Platform's HTTP layer does not name
 * (Islestone module A18a; Islestone's `integrations/http-errors.ts`, sub-phase
 * 3.3b, same licensor). A refused credential and a throttle are Platform's
 * (`IntegrationAuthError`, `IntegrationRateLimitedError`). Messages carry the
 * HTTP status only, never a provider's body.
 */

/** A provider failure of one request: the status only. */
export class ProviderHttpError extends Error {
    constructor(readonly status: number) {
        super(`The calendar provider answered HTTP ${status}.`);
        this.name = 'ProviderHttpError';
    }
}

/**
 * The connection's dedicated calendar is gone at the provider (Islestone's
 * decision 232): an insert into it, or a listing of it, answered 404. The
 * connection moves to CALENDAR_REMOVED.
 */
export class CalendarGoneError extends Error {
    constructor() {
        super('The Islestone calendar no longer exists at the provider.');
        this.name = 'CalendarGoneError';
    }
}
