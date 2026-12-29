/**
 * What a module may ask of a person's calendar connection (Islestone module A18, owner
 * decisions 825 and 856), and all it may: a grant of `eslint-rules/module-boundaries.js`.
 *
 * The connection is Platform's and one for the whole product: its sign-in, its token, the
 * calendar "Inflect" it writes into and its end (`docs/calendar-push-design.md`). A module
 * has a feed on it. It asks for a sign-in, opens the connection to write its own events
 * (Platform refreshes the token and keeps it), and puts its feed on or takes it off.
 */
export { startCalendarSignIn, type CalendarSignIn } from './calendar-connect-start';
export { assertCalendarConnectable, calendarClientConfigured, readCalendarConnectability } from './calendar-connectability';
export { endConnectionIfUnused, ensureOwnCalendar, openCalendarConnection } from './calendar-connection-session';
export { markConsentRevoked } from './calendar-consent-health';
export { changeCalendarConnection } from './calendar-push-person';
export {
    addModuleFeedInTx,
    calendarJobRun,
    dropModuleFeedInTx,
    letGoOfCalendarInTx,
    markEndingWithLastFeedInTx,
    readConnectionsForFeed,
    recordOwnCalendarRemoved,
    type CalendarConnectionForFeed,
    type CalendarConnectOutcome,
    type CalendarProviderId,
} from './user-calendar-connection';
