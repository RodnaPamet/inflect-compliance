/**
 * The door a module has to a person's calendar connection (owner decisions 825 and 856).
 * The connection holds a token for somebody's Google or Microsoft account, so what a
 * module may call on it is a short list, and a longer one is a decision.
 */
import * as door from '@/app-layer/usecases/module-calendar';
import * as connection from '@/app-layer/usecases/user-calendar-connection';

it('hands a module what a feed needs, and nothing that stores or ends a token by itself', () => {
    expect(Object.keys(door).sort()).toEqual([
        'addModuleFeedInTx',
        'assertCalendarConnectable',
        'calendarClientConfigured',
        'calendarJobRun',
        'changeCalendarConnection',
        'dropModuleFeedInTx',
        'endConnectionIfUnused',
        'ensureOwnCalendar',
        'letGoOfCalendarInTx',
        'markConsentRevoked',
        'markEndingWithLastFeedInTx',
        'openCalendarConnection',
        'readCalendarConnectability',
        'readConnectionsForFeed',
        'recordOwnCalendarRemoved',
        'startCalendarSignIn',
    ]);
    for (const kept of ['saveCalendarConnection', 'readStoredCalendarToken', 'persistCalendarTokenForPush', 'revokeCalendarConnection'] as const) {
        expect(connection[kept]).toBeInstanceOf(Function);
        expect(door).not.toHaveProperty(kept);
    }
});
