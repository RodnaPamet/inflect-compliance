/**
 * Binds a Microsoft admin-consent round trip to the browser, the workspace and
 * the administrator who started it.
 *
 * The sealing is `../../admin-consent-flow.ts`: an HttpOnly cookie signed with
 * a key derived from `AUTH_SECRET`, scoped to the ONE callback path, and a
 * random id as `state`.
 *
 * Its own cookie, path and HKDF label — not a mode of the personal connect flow
 * (`oauth-flow.ts`). The two callbacks answer different authorities (one
 * person's calendar; a grant for the whole organisation), and a flow sealed for
 * one must never verify at the other.
 *
 * There is no PKCE here: `/adminconsent` returns no authorization code, so
 * there is nothing for a verifier to protect.
 *
 * @module integrations/providers/calendar/admin-consent-flow
 */
import { defineAdminConsentFlow } from '../../admin-consent-flow';

export const CALENDAR_ADMIN_FLOW_COOKIE = 'inflect_cal_admin_flow';

/** The cookie the pre-#5937-step-3 consent route set, scoped to `/`. Cleared on every callback. */
export const LEGACY_CALENDAR_ADMIN_STATE_COOKIE = 'cal_admin_state';

/** The only path the flow cookie is sent to: where Entra returns. */
export const CALENDAR_ADMIN_CALLBACK_PATH = '/api/integrations/calendar/admin-callback';

const flow = defineAdminConsentFlow({
    name: 'calendar admin consent flow',
    cookie: CALENDAR_ADMIN_FLOW_COOKIE,
    callbackPath: CALENDAR_ADMIN_CALLBACK_PATH,
    keyLabel: 'inflect-calendar-admin-consent-flow-v1',
    legacyCookie: LEGACY_CALENDAR_ADMIN_STATE_COOKIE,
    namesConnection: false,
});

export const prepareCalendarAdminConsentFlow = flow.prepare;
export const readCalendarAdminConsentFlow = flow.read;
/** Spend the flow: the callback answers once, whatever it answers. */
export const clearCalendarAdminConsentFlow = flow.clear;
