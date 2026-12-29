/**
 * One person's calendar, end to end, over an in-memory database (#5937 step 2):
 * the nightly push (per-person cap, removals first, rotated token persisted
 * BEFORE use), the move out of the person's first calendar (owner decision 856),
 * the nightly retry of a disconnect, and the disconnect itself (events removed
 * FIRST, then the calendar, then the token).
 *
 * The real store, sweep and reconciler run; only the database, the provider, a
 * module's feed and the generation are fakes. The integration suite
 * `tests/integration/calendar-push-writer.test.ts` runs the same path on a real
 * database under RLS.
 */
const logEvent = jest.fn(async () => undefined);
jest.mock('@/app-layer/events/audit', () => ({ logEvent: (...a: unknown[]) => logEvent(...(a as [])) }));

import {
    changeCalendarConnection,
    pushOneConnection as pushOne,
    disconnectCalendar,
    DISCONNECT_INLINE_REMOVALS,
    PUSH_ACTIONS_PER_PERSON_PER_RUN,
    DISCONNECT_RETRY_DAYS,
} from '@/app-layer/usecases/calendar-push-person';
import { openCalendarConnection, ROTATION_SETTLE_MS } from '@/app-layer/usecases/calendar-connection-session';
import { DISCONNECTED_REASON, DISCONNECTED_WITH_REMAINDER_REASON, MOVED_REASON } from '@/app-layer/usecases/user-calendar-connection';
import { CalendarGoneError } from '@/app-layer/integrations/providers/calendar/calendar-http';
import type { CalendarWriter } from '@/app-layer/usecases/calendar-reconcile-sweep';
import type { PushableEvent } from '@/app-layer/usecases/calendar-event-reconcile';
import type { CalendarTenantRun } from '@/app-layer/usecases/user-calendar-connection';
import { IntegrationAuthError, IntegrationRateLimitedError } from '@/app-layer/integrations/http-resilience';
import { makeRequestContext } from '../helpers/make-context';

const TENANT = 't1';
const USER = 'u1';
const NOW = new Date('2026-11-25T03:00:00.000Z');
const FRESH = { accessToken: 'at', refreshToken: 'rt', expiresAt: Math.floor(NOW.getTime() / 1000) + 3600 };

type Row = Record<string, unknown>;

/** Just enough of Prisma for the push path, with a log of every write. */
function memoryDb(connection: Row | null, consent: Row | null = { externalTenantId: 'entra-dir-1', revokedAt: null }) {
    const writes: string[] = [];
    const mappings: Row[] = [];
    const conn = connection ? { ...connection } : null;
    const holds = (value: unknown, asked: unknown): boolean => {
        if (asked === null || typeof asked !== 'object' || asked instanceof Date) return value === asked;
        const op = asked as { not?: unknown; isEmpty?: boolean };
        if ('not' in op) return value !== op.not;
        if ('isEmpty' in op) return ((value as unknown[]).length === 0) === op.isEmpty;
        throw new Error(`memoryDb: a filter it does not know: ${JSON.stringify(asked)}`);
    };
    const matches = (row: Row, where: Row): boolean =>
        Object.entries(where).every(([k, v]): boolean => (k === 'NOT' ? !matches(row, v as Row) : holds(row[k], v)));
    const db = {
        userCalendarConnection: {
            findUnique: async () => (conn ? { ...conn } : null),
            count: async ({ where }: { where: Row }) => (conn && matches(conn, where) ? 1 : 0),
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                if (!conn || !matches(conn, where)) return { count: 0 };
                Object.assign(conn, data);
                writes.push(`connection:${Object.keys(data).sort().join(',')}`);
                return { count: 1 };
            },
        },
        tenantCalendarConsent: { findUnique: async () => (consent ? { ...consent } : null) },
        tenant: { findUnique: async () => ({ defaultLocale: 'bg' }) },
        tenantMembership: { count: async () => (isMember ? 1 : 0) },
        userCalendarEventMapping: {
            findMany: async ({ where }: { where: Row }) => mappings.filter((m) => matches(m, where)).map((m) => ({ ...m })),
            count: async ({ where }: { where: Row }) => mappings.filter((m) => matches(m, where)).length,
            upsert: async ({ where, create, update }: { where: { tenantId_userId_provider_sourceKey_sourceEntityId: Row }; create: Row; update: Row }) => {
                const key = where.tenantId_userId_provider_sourceKey_sourceEntityId;
                const found = mappings.find((m) => matches(m, key));
                if (found) Object.assign(found, update);
                else mappings.push({ ...create });
                writes.push('mapping:upsert');
            },
            updateMany: async ({ where, data }: { where: Row; data: Row }) => {
                mappings.filter((m) => matches(m, where)).forEach((m) => Object.assign(m, data));
                writes.push(`mapping:${String(data.state)}`);
            },
            deleteMany: async ({ where }: { where: Row }) => {
                const gone = mappings.filter((m) => matches(m, where));
                gone.forEach((m) => mappings.splice(mappings.indexOf(m), 1));
                writes.push('mapping:drop');
                return { count: gone.length };
            },
        },
    };
    const run: CalendarTenantRun = (cb) => cb(db as never);
    return { db, run, conn: () => conn, mappings, writes };
}

/** Whether the person has a membership in the workspace, active or not. */
let isMember = true;

jest.mock('@/lib/db-context', () => ({
    runInTenantContext: (_ctx: unknown, cb: (db: unknown) => unknown) => currentDb.run(cb as never),
    runInTenantJobContext: (_job: unknown, cb: (db: unknown) => unknown) => currentDb.run(cb as never),
}));
let currentDb: ReturnType<typeof memoryDb>;

/** A module's feed on the connection, as the registry hands it over. */
const feed = { assertMayTurnOn: jest.fn(), turnOn: jest.fn(), stop: jest.fn(async () => ({ removing: 0, left: 0 })), returnPath: '/x' };
jest.mock('@/lib/modules/calendar-feeds', () => ({
    ...jest.requireActual('@/lib/modules/calendar-feeds'),
    loadCalendarFeed: async () => feed,
}));

const OWN = 'inflect-cal';
const APP_CREATED = ['https://www.googleapis.com/auth/calendar.app.created'];

/** A connection of today: a calendar of its own, the deadlines in it, no module's feed. */
function connection(over: Row = {}): Row {
    return {
        id: 'conn-1', tenantId: TENANT, userId: USER, provider: 'google-calendar',
        tokenEncrypted: JSON.stringify(FRESH), scopesGranted: APP_CREATED, revokedAt: null, revokedReason: null, disconnectRequestedAt: null,
        externalCalendarId: OWN, calendarRemovedAt: null, deadlinesEnabled: true, moduleFeeds: [], ...over,
    };
}

/** The calendars at the provider: which were made, and which deleted. */
function fakeCalendars(log: string[], opts: { deleteIfEmpty?: () => Promise<'deleted' | 'not_empty' | 'gone'>; ids?: string[]; exists?: boolean } = {}) {
    const ids = opts.ids ?? ['made-1', 'made-2'];
    return () => ({
        create: async () => {
            const id = ids.shift()!;
            log.push(`make:${id}`);
            return id;
        },
        exists: async () => opts.exists ?? true,
        deleteIfEmpty: async (id: string) => {
            log.push(`token-at-delete:${currentDb.conn()?.tokenEncrypted ? 'kept' : 'gone'}`);
            const out = await (opts.deleteIfEmpty?.() ?? Promise.resolve('deleted' as const));
            log.push(`calendar-${out}:${id}`);
            return out;
        },
    });
}

/** A calendar that really holds events, and records the order of calls. */
function fakeWriter(log: string[], opts: { failRemove?: Set<string>; throwOnRemove?: Error; throwOnInsert?: Error } = {}) {
    const events = new Set<string>();
    const writer: CalendarWriter = {
        async insert({ clientEventId }) {
            if (opts.throwOnInsert) throw opts.throwOnInsert;
            log.push(`insert:${clientEventId.slice(0, 6)}`);
            events.add(clientEventId);
            return { remoteEventId: clientEventId };
        },
        async patch({ remoteEventId }) {
            log.push(`patch:${remoteEventId.slice(0, 6)}`);
        },
        async remove({ remoteEventId }) {
            if (opts.throwOnRemove) throw opts.throwOnRemove;
            if (opts.failRemove?.has(remoteEventId)) throw new Error('remove failed');
            log.push(`remove:${remoteEventId.slice(0, 6)}`);
            events.delete(remoteEventId);
        },
    };
    return { writer, events };
}

const event = (i: number): PushableEvent => ({
    sourceKey: 'task-due',
    sourceEntityId: `task-${String(i).padStart(3, '0')}`,
    title: `Task ${i}`,
    startsAt: '2026-12-01T00:00:00.000Z',
    endsAt: null,
    description: null,
});
const generated = (events: PushableEvent[]) =>
    jest.fn(async () => ({ kind: 'generated' as const, events, omittedSources: [] }));

const identity = { tenantId: TENANT, userId: USER, provider: 'google-calendar' as const };
const OPTS = { locale: 'bg' as const, publicOrigin: 'https://app.example.test' };

/** The nightly run, with calendars at the provider that are there unless a test says otherwise. */
const pushOneConnection: typeof pushOne = (run, who, opts, deps) => pushOne(run, who, opts, { ownCalendarFor: fakeCalendars([]), ...deps });

beforeEach(() => {
    jest.clearAllMocks();
    isMember = true;
});

describe('the nightly push', () => {
    it('makes at most PUSH_ACTIONS_PER_PERSON_PER_RUN provider calls, and the next run carries on', async () => {
        currentDb = memoryDb(connection());
        const log: string[] = [];
        const { writer, events } = fakeWriter(log);
        const desired = Array.from({ length: PUSH_ACTIONS_PER_PERSON_PER_RUN + 10 }, (_, i) => event(i));
        const deps = { writerFor: () => writer, generate: generated(desired) as never, now: () => NOW };

        const first = await pushOneConnection(currentDb.run, identity, OPTS, deps);
        expect(first).toMatchObject({ kind: 'pushed', inserted: PUSH_ACTIONS_PER_PERSON_PER_RUN, deferred: 10 });
        expect(log).toHaveLength(PUSH_ACTIONS_PER_PERSON_PER_RUN);

        const second = await pushOneConnection(currentDb.run, identity, OPTS, deps);
        expect(second).toMatchObject({ kind: 'pushed', inserted: 10, deferred: 0 });
        expect(events.size).toBe(PUSH_ACTIONS_PER_PERSON_PER_RUN + 10);
        expect(currentDb.mappings).toHaveLength(PUSH_ACTIONS_PER_PERSON_PER_RUN + 10);

        // An unchanged calendar makes no provider call at all.
        log.length = 0;
        const third = await pushOneConnection(currentDb.run, identity, OPTS, deps);
        expect(third).toMatchObject({ kind: 'pushed', changed: false });
        expect(log).toEqual([]);
    });

    it('the cap never holds a REMOVAL behind a backlog of new deadlines', async () => {
        currentDb = memoryDb(connection());
        const log: string[] = [];
        const { writer } = fakeWriter(log);
        // One event pushed earlier, which the person may no longer see…
        await pushOneConnection(currentDb.run, identity, OPTS, {
            writerFor: () => writer, generate: generated([event(999)]) as never, now: () => NOW,
        });
        log.length = 0;
        // …and a backlog larger than the cap arriving the same night.
        const backlog = Array.from({ length: PUSH_ACTIONS_PER_PERSON_PER_RUN + 5 }, (_, i) => event(i));
        await pushOneConnection(currentDb.run, identity, OPTS, {
            writerFor: () => writer, generate: generated(backlog) as never, now: () => NOW,
        });
        expect(log[0]).toMatch(/^remove:/);
    });

    it('passes the workspace language and the public origin to the generation', async () => {
        currentDb = memoryDb(connection());
        const generate = generated([]);
        await pushOneConnection(currentDb.run, identity, OPTS, {
            writerFor: () => fakeWriter([]).writer, generate: generate as never, now: () => NOW,
        });
        expect(generate).toHaveBeenCalledWith(
            expect.objectContaining({ tenantId: TENANT, userId: USER, locale: 'bg', publicOrigin: 'https://app.example.test' }),
            expect.anything(),
        );
    });

    it('stamps lastPushedAt', async () => {
        currentDb = memoryDb(connection());
        await pushOneConnection(currentDb.run, identity, OPTS, {
            writerFor: () => fakeWriter([]).writer, generate: generated([]) as never, now: () => NOW,
        });
        expect(currentDb.conn()?.lastPushedAt).toEqual(NOW);
    });

    describe('Microsoft, with the organisation consent withdrawn in Inflect (owner decision 2026-11-25)', () => {
        const outlook = { ...identity, provider: 'outlook-calendar' as const };

        it.each([
            ['withdrawn', { externalTenantId: 'entra-dir-1', revokedAt: NOW }],
            ['never recorded', null],
        ])('consent %s: nothing is sent and the connection is kept', async (_label, consent) => {
            currentDb = memoryDb(connection({ provider: 'outlook-calendar' }), consent);
            const log: string[] = [];
            const generate = generated([event(1)]);
            const out = await pushOneConnection(currentDb.run, outlook, OPTS, {
                writerFor: () => fakeWriter(log).writer, generate: generate as never, now: () => NOW,
            });
            expect(out).toEqual({ kind: 'consent-withdrawn' });
            expect(log).toEqual([]);
            expect(generate).not.toHaveBeenCalled();
            expect(currentDb.writes).toEqual([]);
            expect(currentDb.conn()?.revokedAt).toBeNull();
        });

        it('a disconnect is not held: removing the events is the person taking them out', async () => {
            currentDb = memoryDb(
                connection({ provider: 'outlook-calendar', disconnectRequestedAt: NOW }),
                { externalTenantId: 'entra-dir-1', revokedAt: NOW },
            );
            const out = await pushOneConnection(currentDb.run, outlook, OPTS, {
                writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([]), generate: generated([]) as never, now: () => NOW,
            });
            expect(out).toMatchObject({ kind: 'disconnect', finished: true });
        });

        it('Google is never held by the Microsoft record', async () => {
            currentDb = memoryDb(connection(), { externalTenantId: 'x', revokedAt: NOW });
            const out = await pushOneConnection(currentDb.run, identity, OPTS, {
                writerFor: () => fakeWriter([]).writer, generate: generated([]) as never, now: () => NOW,
            });
            expect(out.kind).toBe('pushed');
        });
    });

    it('a revoked connection is skipped, and nothing is written', async () => {
        currentDb = memoryDb(connection({ revokedAt: NOW }));
        const out = await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: () => fakeWriter([]).writer });
        expect(out).toEqual({ kind: 'skipped' });
        expect(currentDb.writes).toEqual([]);
    });

    it('an expired token is refreshed and PERSISTED before the writer uses it', async () => {
        const expired = { ...FRESH, expiresAt: Math.floor(NOW.getTime() / 1000) - 10 };
        currentDb = memoryDb(connection({ provider: 'outlook-calendar', tokenEncrypted: JSON.stringify(expired) }));
        const order: string[] = [];
        const refresh = jest.fn(async (_p: string, rt: string) => {
            order.push(`refresh:${rt}`);
            return { accessToken: 'at-2', refreshToken: 'rt-2', expiresAt: expired.expiresAt + 7200 };
        });
        const writerFor = (_p: string, tokens: { current(): Promise<string> }) => ({
            async insert() {
                const token = await tokens.current();
                order.push(`stored:${JSON.parse(String(currentDb.conn()?.tokenEncrypted)).refreshToken}`);
                order.push(`insert-with:${token}`);
                return { remoteEventId: 'r1' };
            },
            async patch() {},
            async remove() {},
        });
        await pushOneConnection(currentDb.run, { ...identity, provider: 'outlook-calendar' }, OPTS, {
            writerFor: writerFor as never, refresh, generate: generated([event(1)]) as never, now: () => NOW,
        });
        // Microsoft rotates the refresh token: the new one is on disk before
        // the access token is used.
        expect(order).toEqual(['refresh:rt', 'stored:rt-2', 'insert-with:at-2']);
    });
});

describe('the calendar everything goes into (owner decision 856)', () => {
    const outlook = { ...identity, provider: 'outlook-calendar' as const };
    const asked = (log: string[], opts: Parameters<typeof fakeWriter>[1] = {}) => {
        const places: Array<string | null> = [];
        const { writer } = fakeWriter(log, opts);
        return { places, writerFor: (_p: unknown, _t: unknown, calendarId: string | null) => (places.push(calendarId), writer) };
    };
    /** Events recorded with no calendar named: what the push wrote before the decision. */
    const old = (n: number, provider: string) =>
        Array.from({ length: n }, (_, i): Row => ({
            tenantId: TENANT, userId: USER, provider, externalCalendarId: null, sourceKey: 'task-due', sourceEntityId: `old-${String(i).padStart(3, '0')}`,
            remoteEventId: `old-${String(i).padStart(3, '0')}`, clientEventId: `c${i}`, contentHash: 'h', state: 'PUSHED',
        }));

    it('is made by the first run that has something for it, recorded, and used from then on', async () => {
        currentDb = memoryDb(connection({ externalCalendarId: null }));
        const log: string[] = [];
        const { places, writerFor } = asked(log);
        const deps = { writerFor, ownCalendarFor: fakeCalendars(log), generate: generated([event(1)]) as never, now: () => NOW };
        await expect(pushOneConnection(currentDb.run, identity, OPTS, deps)).resolves.toMatchObject({ kind: 'pushed', inserted: 1 });
        expect(log[0]).toBe('make:made-1');
        expect(places.at(-1)).toBe('made-1');
        expect(currentDb.conn()?.externalCalendarId).toBe('made-1');
        expect(currentDb.mappings).toEqual([expect.objectContaining({ externalCalendarId: 'made-1' })]);

        log.length = 0;
        await pushOneConnection(currentDb.run, identity, OPTS, deps);
        expect(log).toEqual([]);
    });

    it('when another run made one at the same moment, that one is used and ours is deleted', async () => {
        currentDb = memoryDb(connection({ externalCalendarId: null }));
        const log: string[] = [];
        const { places, writerFor } = asked(log);
        const calendars = fakeCalendars(log)();
        const ownCalendarFor = () => ({
            ...calendars,
            create: async () => {
                const id = await calendars.create();
                // A module's run records its calendar first.
                currentDb.conn()!.externalCalendarId = 'theirs';
                return id;
            },
        });
        await pushOneConnection(currentDb.run, identity, OPTS, { writerFor, ownCalendarFor, generate: generated([event(1)]) as never, now: () => NOW });
        expect(log).toEqual(['make:made-1', 'token-at-delete:kept', 'calendar-deleted:made-1', expect.stringMatching(/^insert:/)]);
        expect(places.at(-1)).toBe('theirs');
    });

    it('an Outlook connection moves: the old events leave the first calendar, then the new one is filled', async () => {
        currentDb = memoryDb(connection({ provider: 'outlook-calendar', scopesGranted: ['Calendars.ReadWrite'], externalCalendarId: null }));
        currentDb.mappings.push(...old(2, 'outlook-calendar'));
        const log: string[] = [];
        const { places, writerFor } = asked(log);
        const out = await pushOneConnection(currentDb.run, outlook, OPTS, { writerFor, ownCalendarFor: fakeCalendars(log), generate: generated([event(1)]) as never, now: () => NOW });
        expect(out).toMatchObject({ kind: 'pushed', deleted: 2, inserted: 1 });
        expect(log).toEqual(['remove:old-00', 'remove:old-00', 'make:made-1', expect.stringMatching(/^insert:/)]);
        expect(places).toEqual([null, 'made-1']);
        expect(currentDb.mappings).toHaveLength(1);
    });

    it('a long move takes several nights, and nothing new is written before it is done', async () => {
        currentDb = memoryDb(connection({ provider: 'outlook-calendar', externalCalendarId: null }));
        currentDb.mappings.push(...old(PUSH_ACTIONS_PER_PERSON_PER_RUN + 3, 'outlook-calendar'));
        const log: string[] = [];
        const deps = { writerFor: asked(log).writerFor, ownCalendarFor: fakeCalendars(log), generate: generated([event(1)]) as never, now: () => NOW };
        await expect(pushOneConnection(currentDb.run, outlook, OPTS, deps)).resolves.toEqual({
            kind: 'moving', changed: true, deleted: PUSH_ACTIONS_PER_PERSON_PER_RUN, remaining: 3, finished: false,
        });
        expect(log.some((l) => l.startsWith('make') || l.startsWith('insert'))).toBe(false);
        await expect(pushOneConnection(currentDb.run, outlook, OPTS, deps)).resolves.toMatchObject({ kind: 'pushed', deleted: 3, inserted: 1 });
    });

    it('a Google connection from before cannot make one: it is emptied and ends, and the person connects again', async () => {
        currentDb = memoryDb(connection({ scopesGranted: ['https://www.googleapis.com/auth/calendar.events'], externalCalendarId: null }));
        currentDb.mappings.push(...old(1, 'google-calendar'));
        const log: string[] = [];
        const out = await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked(log).writerFor, ownCalendarFor: fakeCalendars(log), generate: generated([event(1)]) as never, now: () => NOW });
        expect(out).toEqual({ kind: 'moving', changed: true, deleted: 1, remaining: 0, finished: true });
        expect(log).toEqual(['remove:old-00']);
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: MOVED_REASON });
        expect(currentDb.mappings).toHaveLength(0);
    });

    it('a connection whose redirect named no permission keeps the calendar it has', async () => {
        currentDb = memoryDb(connection({ scopesGranted: [] }));
        await expect(
            pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked([]).writerFor, generate: generated([event(1)]) as never, now: () => NOW }),
        ).resolves.toMatchObject({ kind: 'pushed', inserted: 1 });
    });

    it('deleted by the person: recorded, its events forgotten, and nothing is pushed until they ask for it again', async () => {
        currentDb = memoryDb(connection());
        const log: string[] = [];
        const generate = generated([event(1)]) as never;
        await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked(log).writerFor, generate, now: () => NOW });

        const gone = { writerFor: asked(log, { throwOnInsert: new CalendarGoneError() }).writerFor, ownCalendarFor: fakeCalendars(log), generate: generated([event(1), event(2)]) as never, now: () => NOW };
        await expect(pushOneConnection(currentDb.run, identity, OPTS, gone)).resolves.toEqual({ kind: 'calendar-removed' });
        expect(currentDb.conn()).toMatchObject({ externalCalendarId: null, calendarRemovedAt: NOW, revokedAt: null });
        expect(currentDb.mappings).toHaveLength(0);

        log.length = 0;
        await expect(pushOneConnection(currentDb.run, identity, OPTS, gone)).resolves.toEqual({ kind: 'calendar-removed' });
        expect(log).toEqual([]);

        await changeCalendarConnection(makeRequestContext('EDITOR', { tenantId: TENANT, userId: USER }), 'google-calendar', 'recreate', { now: () => NOW });
        await expect(
            pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked(log).writerFor, ownCalendarFor: fakeCalendars(log), generate, now: () => NOW }),
        ).resolves.toMatchObject({ kind: 'pushed', inserted: 1 });
        expect(log[0]).toBe('make:made-1');
    });

    it('deleted by the person is found on a night without anything to write', async () => {
        currentDb = memoryDb(connection());
        const deps = { writerFor: asked([]).writerFor, generate: generated([event(1)]) as never, now: () => NOW };
        await pushOneConnection(currentDb.run, identity, OPTS, deps);
        const log: string[] = [];
        await expect(
            pushOneConnection(currentDb.run, identity, OPTS, { ...deps, writerFor: asked(log).writerFor, ownCalendarFor: fakeCalendars([], { exists: false }) }),
        ).resolves.toEqual({ kind: 'calendar-removed' });
        expect(log).toEqual([]);
        expect(currentDb.conn()).toMatchObject({ externalCalendarId: null, calendarRemovedAt: NOW });
    });

    it('a deleted calendar with the deadlines taken out and nothing else in it ends the connection', async () => {
        currentDb = memoryDb(connection({ externalCalendarId: null, calendarRemovedAt: NOW, deadlinesEnabled: false }));
        await expect(pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked([]).writerFor, now: () => NOW })).resolves.toMatchObject({ kind: 'deadlines-off', changed: true });
        expect(currentDb.conn()?.tokenEncrypted).toBe('');
    });

    describe('an event that cannot be removed from the first calendar', () => {
        const stuck = { failRemove: new Set(['old-000']) };

        it('does not hold up the others; its own deadline is not written a second time', async () => {
            currentDb = memoryDb(connection({ provider: 'outlook-calendar', externalCalendarId: null }));
            currentDb.mappings.push(...old(2, 'outlook-calendar'));
            const deadlines = generated([{ ...event(1), sourceEntityId: 'old-000' }, { ...event(1), sourceEntityId: 'old-001' }, event(2)]) as never;
            const log: string[] = [];
            const deps = { writerFor: asked(log, stuck).writerFor, generate: deadlines, now: () => NOW };
            await expect(pushOneConnection(currentDb.run, outlook, OPTS, deps)).resolves.toMatchObject({ kind: 'pushed', deleted: 1, inserted: 2, failures: 1 });
            expect(currentDb.mappings.map((m) => [m.sourceEntityId, m.externalCalendarId])).toEqual([['old-000', null], ['old-001', 'made-1'], ['task-002', 'made-1']]);

            // The night it can be removed, its deadline goes into the new calendar.
            const free = { ...deps, writerFor: asked(log).writerFor };
            await expect(pushOneConnection(currentDb.run, outlook, OPTS, free)).resolves.toMatchObject({ kind: 'pushed', deleted: 1, inserted: 1, failures: 0 });
            expect(currentDb.mappings.every((m) => m.externalCalendarId === 'made-1')).toBe(true);
        });

        it(`a Google connection waits for it ${DISCONNECT_RETRY_DAYS} days after its last push, then ends all the same`, async () => {
            const google = { scopesGranted: ['https://www.googleapis.com/auth/calendar.events'], externalCalendarId: null };
            currentDb = memoryDb(connection({ ...google, lastPushedAt: NOW }));
            currentDb.mappings.push(...old(1, 'google-calendar'));
            const at = (days: number) => ({ writerFor: asked([], stuck).writerFor, now: () => new Date(NOW.getTime() + days * 86_400_000) });
            await expect(pushOneConnection(currentDb.run, identity, OPTS, at(DISCONNECT_RETRY_DAYS - 1))).resolves.toMatchObject({ kind: 'moving', remaining: 1, finished: false });
            expect(currentDb.conn()?.revokedAt).toBeNull();
            await expect(pushOneConnection(currentDb.run, identity, OPTS, at(DISCONNECT_RETRY_DAYS))).resolves.toMatchObject({ kind: 'moving', remaining: 1, finished: true });
            expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: MOVED_REASON });
        });
    });

    it('with the deadlines off, what was pushed is taken out and nothing is added', async () => {
        currentDb = memoryDb(connection({ moduleFeeds: ['PM_WORK_ITEMS'] }));
        const log: string[] = [];
        await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked(log).writerFor, generate: generated([event(1), event(2)]) as never, now: () => NOW });
        currentDb.conn()!.deadlinesEnabled = false;
        log.length = 0;
        const generate = jest.fn();
        const out = await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: asked(log).writerFor, ownCalendarFor: fakeCalendars(log), generate: generate as never, now: () => NOW });
        expect(out).toEqual({ kind: 'deadlines-off', changed: true, deleted: 2, remaining: 0 });
        expect(generate).not.toHaveBeenCalled();
        // A module still has items in it: the calendar and the token stay.
        expect(log.every((l) => l.startsWith('remove:'))).toBe(true);
        expect(currentDb.conn()?.revokedAt).toBeNull();
    });
});

describe('two runs on one connection', () => {
    const expired = { ...FRESH, expiresAt: Math.floor(NOW.getTime() / 1000) - 10 };
    const theirs = { accessToken: 'at-theirs', refreshToken: 'rt-theirs', expiresAt: FRESH.expiresAt };
    const usesToken = (used: string[]) => (_p: unknown, tokens: { current(): Promise<string>; refresh(): Promise<string> }) => ({
        async insert() {
            used.push(await tokens.current());
            return { remoteEventId: 'r1' };
        },
        async patch() {},
        async remove() {},
    });

    it('a pair the other run renewed is used, not renewed once more', async () => {
        currentDb = memoryDb(connection({ tokenEncrypted: JSON.stringify(expired) }));
        const refresh = jest.fn();
        const used: string[] = [];
        const generate = jest.fn(async () => {
            currentDb.conn()!.tokenEncrypted = JSON.stringify(theirs);
            return { kind: 'generated' as const, events: [event(1)], omittedSources: [] };
        });
        await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: usesToken(used) as never, refresh, generate: generate as never, now: () => NOW });
        expect(used).toEqual(['at-theirs']);
        expect(refresh).not.toHaveBeenCalled();
    });

    it('a refused refresh asks what is stored now before it says that consent is gone', async () => {
        currentDb = memoryDb(connection({ tokenEncrypted: JSON.stringify(expired) }));
        const used: string[] = [];
        // The other run renews while ours is on its way: Microsoft refuses the pair it replaced.
        const refresh = jest.fn(async () => {
            currentDb.conn()!.tokenEncrypted = JSON.stringify(theirs);
            throw new IntegrationAuthError(401, 'https://token');
        });
        await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: usesToken(used) as never, refresh, generate: generated([event(1)]) as never, now: () => NOW });
        expect(used).toEqual(['at-theirs']);
        expect(refresh).toHaveBeenCalledTimes(1);

        // With nothing newer stored it is the answer, and the caller ends the connection.
        currentDb = memoryDb(connection({ tokenEncrypted: JSON.stringify(expired) }));
        const refused = jest.fn(async () => {
            throw new IntegrationAuthError(401, 'https://token');
        });
        await expect(
            pushOneConnection(currentDb.run, identity, OPTS, { writerFor: usesToken(used) as never, refresh: refused, generate: generated([event(1)]) as never, now: () => NOW }),
        ).rejects.toBeInstanceOf(IntegrationAuthError);
    });
});

describe("Microsoft issues a new pair with every refresh, and may refuse the old one at once", () => {
    const outlook = { ...identity, provider: 'outlook-calendar' as const };
    const expired = { ...FRESH, expiresAt: Math.floor(NOW.getTime() / 1000) - 10 };
    const refused = async () => {
        throw new IntegrationAuthError(401, 'https://token');
    };
    const using = (used: string[], wait: (ms: number) => Promise<void>) => ({
        writerFor: ((_p: unknown, tokens: { current(): Promise<string> }) => ({
            insert: async () => {
                used.push(await tokens.current());
                return { remoteEventId: 'r1' };
            },
            patch: async () => {},
            remove: async () => {},
        })) as never,
        refresh: jest.fn(refused),
        wait: jest.fn(wait),
        generate: generated([event(1)]) as never,
        now: () => NOW,
    });

    it('refused, with the other run about to store its pair: it waits a moment, and uses that one', async () => {
        currentDb = memoryDb(connection({ provider: 'outlook-calendar', tokenEncrypted: JSON.stringify(expired) }));
        const used: string[] = [];
        const deps = using(used, async () => {
            currentDb.conn()!.tokenEncrypted = JSON.stringify({ accessToken: 'at-theirs', refreshToken: 'rt-theirs', expiresAt: FRESH.expiresAt });
        });
        await expect(pushOneConnection(currentDb.run, outlook, OPTS, deps)).resolves.toMatchObject({ kind: 'pushed', inserted: 1 });
        expect(used).toEqual(['at-theirs']);
        expect(deps.refresh).toHaveBeenCalledTimes(1);
        expect(deps.wait.mock.calls).toEqual([[ROTATION_SETTLE_MS]]);
    });

    it('refused, and nothing newer after the wait: consent is gone', async () => {
        currentDb = memoryDb(connection({ provider: 'outlook-calendar', tokenEncrypted: JSON.stringify(expired) }));
        const deps = using([], async () => {});
        await expect(pushOneConnection(currentDb.run, outlook, OPTS, deps)).rejects.toBeInstanceOf(IntegrationAuthError);
        expect(deps.wait).toHaveBeenCalledTimes(1);
    });

    it('Google keeps the pair it had: nothing is waited for', async () => {
        currentDb = memoryDb(connection({ tokenEncrypted: JSON.stringify(expired) }));
        const deps = using([], async () => {});
        await expect(pushOneConnection(currentDb.run, identity, OPTS, deps)).rejects.toBeInstanceOf(IntegrationAuthError);
        expect(deps.wait).not.toHaveBeenCalled();
    });

    it('what a module gets to hold is what hands out the access token, never the stored pair', async () => {
        currentDb = memoryDb(connection());
        const opened = await openCalendarConnection(currentDb.run, identity, { now: () => NOW });
        await expect(opened!.tokens.current()).resolves.toBe('at');
        expect(JSON.stringify(opened)).not.toMatch(/refreshToken|"rt"/);
    });
});

describe('a person who left the workspace', () => {
    it('is disconnected by the nightly run, whichever way they left', async () => {
        currentDb = memoryDb(connection());
        const log: string[] = [];
        const deps = { writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log), generate: generated([event(1)]) as never, now: () => NOW };
        await pushOneConnection(currentDb.run, identity, OPTS, deps);
        isMember = false;
        log.length = 0;
        await expect(pushOneConnection(currentDb.run, identity, OPTS, deps)).resolves.toMatchObject({ kind: 'disconnect', finished: true, deleted: 1 });
        expect(log).toEqual([expect.stringMatching(/^remove:/), 'token-at-delete:kept', `calendar-deleted:${OWN}`]);
        expect(currentDb.conn()?.tokenEncrypted).toBe('');
    });

    it("with a module's items in it, the token waits for them", async () => {
        currentDb = memoryDb(connection({ moduleFeeds: ['PM_WORK_ITEMS'] }));
        isMember = false;
        await expect(pushOneConnection(currentDb.run, identity, OPTS, { writerFor: () => fakeWriter([]).writer, now: () => NOW })).resolves.toMatchObject({ kind: 'disconnect', finished: false });
        expect(currentDb.conn()).toMatchObject({ disconnectRequestedAt: NOW, revokedAt: null });
    });
});

describe('disconnect: events FIRST, then the calendar, then the token', () => {
    async function pushed(n: number, over: Row = {}) {
        currentDb = memoryDb(connection(over));
        const { writer } = fakeWriter([]);
        await pushOneConnection(currentDb.run, { ...identity, provider: (over.provider as 'google-calendar') ?? 'google-calendar' }, OPTS, {
            writerFor: () => writer,
            generate: generated(Array.from({ length: n }, (_, i) => event(i))) as never,
            now: () => NOW,
        });
        currentDb.writes.length = 0;
    }
    const ctx = makeRequestContext('EDITOR', { tenantId: TENANT, userId: USER });

    it.each(['google-calendar', 'outlook-calendar'] as const)('%s: every pushed event, THEN the empty calendar, THEN the token', async (provider) => {
        await pushed(3, { provider });
        const log: string[] = [];
        const { writer } = fakeWriter(log);
        const out = await disconnectCalendar(ctx, provider, { writerFor: () => writer, ownCalendarFor: fakeCalendars(log), now: () => NOW });

        expect(out).toEqual({ status: 'disconnected', removed: 3, left: 0 });
        expect(log.slice(0, 3).every((l) => l.startsWith('remove:'))).toBe(true);
        expect(log.slice(3)).toEqual(['token-at-delete:kept', `calendar-deleted:${OWN}`]);
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_REASON });
        expect(currentDb.mappings).toHaveLength(0);
        expect(logEvent).toHaveBeenCalledWith(
            expect.anything(),
            ctx,
            expect.objectContaining({ action: 'CALENDAR_DISCONNECTED', metadata: expect.objectContaining({ outcome: 'disconnected', removed: 3 }) }),
        );
    });

    it("a calendar with the person's own event in it stays; the connection ends all the same", async () => {
        await pushed(1);
        const log: string[] = [];
        const out = await disconnectCalendar(ctx, 'google-calendar', {
            writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log, { deleteIfEmpty: async () => 'not_empty' }), now: () => NOW,
        });
        expect(out).toEqual({ status: 'disconnected', removed: 1, left: 0 });
        expect(log.at(-1)).toBe(`calendar-not_empty:${OWN}`);
        expect(currentDb.conn()?.tokenEncrypted).toBe('');
    });

    it('a calendar that cannot be deleted now keeps the token for the nightly run', async () => {
        await pushed(1);
        const outage = async () => { throw new Error('503'); };
        const out = await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([], { deleteIfEmpty: outage }), now: () => NOW });
        expect(out).toEqual({ status: 'disconnecting', removed: 1, remaining: 0 });
        expect(currentDb.conn()?.revokedAt).toBeNull();

        const log: string[] = [];
        const night = await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log), now: () => new Date(NOW.getTime() + 86_400_000) });
        expect(night).toMatchObject({ kind: 'disconnect', finished: true });
        expect(log.at(-1)).toBe(`calendar-deleted:${OWN}`);
    });

    it("a module's items on it are asked out first, and the connection waits for them", async () => {
        await pushed(1, { moduleFeeds: ['PM_WORK_ITEMS'] });
        feed.stop.mockResolvedValueOnce({ removing: 4, left: 0 });
        const log: string[] = [];
        const deps = { writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log), now: () => NOW };
        const out = await disconnectCalendar(ctx, 'google-calendar', deps);
        expect(feed.stop).toHaveBeenCalledWith(ctx, 'google-calendar');
        expect(out).toEqual({ status: 'disconnecting', removed: 1, remaining: 4 });
        expect(log.some((l) => l.startsWith('calendar-'))).toBe(false);
        expect(currentDb.conn()?.tokenEncrypted).not.toBe('');

        // The module took its feed off when its last event was gone; the nightly run finishes.
        currentDb.conn()!.moduleFeeds = [];
        await expect(pushOneConnection(currentDb.run, identity, OPTS, deps)).resolves.toMatchObject({ kind: 'disconnect', finished: true });
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_REASON });
    });

    it("items of a module the workspace has no more stay: the connection ends, and the person is told how many", async () => {
        await pushed(1, { moduleFeeds: ['PM_WORK_ITEMS'] });
        feed.stop.mockImplementationOnce(async () => {
            currentDb.conn()!.moduleFeeds = [];
            return { removing: 0, left: 4 };
        });
        const out = await disconnectCalendar(ctx, 'google-calendar', {
            writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([], { deleteIfEmpty: async () => 'not_empty' }), now: () => NOW,
        });
        expect(out).toEqual({ status: 'disconnected', removed: 1, left: 4 });
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_WITH_REMAINDER_REASON });
        expect(logEvent).toHaveBeenCalledWith(expect.anything(), ctx, expect.objectContaining({ metadata: expect.objectContaining({ outcome: 'disconnected', remaining: 4 }) }));
    });

    it('a feed turned on while the disconnect was being marked is asked out too', async () => {
        await pushed(0);
        const { updateMany } = currentDb.db.userCalendarConnection;
        currentDb.db.userCalendarConnection.updateMany = async (args) => {
            const out = await updateMany(args);
            if (args.data.disconnectRequestedAt) currentDb.conn()!.moduleFeeds = ['PM_WORK_ITEMS'];
            return out;
        };
        feed.stop.mockResolvedValueOnce({ removing: 2, left: 0 });
        await expect(disconnectCalendar(ctx, 'google-calendar', { writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([]), now: () => NOW })).resolves.toEqual({
            status: 'disconnecting', removed: 0, remaining: 2,
        });
        expect(feed.stop).toHaveBeenCalledTimes(1);
    });

    it('a person who connects again while the calendar is being deleted keeps their new token', async () => {
        await pushed(1);
        const again = JSON.stringify({ ...FRESH, accessToken: 'at-again' });
        const connectsAgain = async () => {
            Object.assign(currentDb.conn()!, { tokenEncrypted: again, disconnectRequestedAt: null });
            return 'deleted' as const;
        };
        await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([], { deleteIfEmpty: connectsAgain }), now: () => NOW });
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: again, revokedAt: null });
    });

    it('a feed this release does not know does not stop the disconnect; the window ends it', async () => {
        await pushed(0, { moduleFeeds: ['A_FEED_OF_LATER'] });
        const deps = (at: Date) => ({ writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([]), now: () => at });
        await expect(disconnectCalendar(ctx, 'google-calendar', deps(NOW))).resolves.toMatchObject({ status: 'disconnecting' });
        expect(feed.stop).not.toHaveBeenCalled();
        const later = new Date(NOW.getTime() + DISCONNECT_RETRY_DAYS * 86_400_000);
        await expect(pushOneConnection(currentDb.run, identity, OPTS, deps(later))).resolves.toMatchObject({ kind: 'disconnect', finished: true });
        expect(currentDb.conn()?.tokenEncrypted).toBe('');
    });

    it('when a removal fails the connection KEEPS its token and is marked disconnecting', async () => {
        await pushed(2);
        const failing = String(currentDb.mappings[0].remoteEventId);
        const { writer } = fakeWriter([], { failRemove: new Set([failing]) });
        const calendars: string[] = [];
        const out = await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => writer, ownCalendarFor: fakeCalendars(calendars), now: () => NOW });

        expect(out).toEqual({ status: 'disconnecting', removed: 1, remaining: 1 });
        expect(currentDb.conn()).toMatchObject({ revokedAt: null, disconnectRequestedAt: NOW });
        expect(JSON.parse(String(currentDb.conn()?.tokenEncrypted))).toEqual(FRESH);
        expect(currentDb.mappings).toEqual([expect.objectContaining({ remoteEventId: failing, state: 'PENDING_DELETE' })]);
        expect(calendars).toEqual([]);
    });

    it('more events than one request removes are left to the nightly run', async () => {
        await pushed(DISCONNECT_INLINE_REMOVALS + 5);
        const out = await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => fakeWriter([]).writer, ownCalendarFor: fakeCalendars([]), now: () => NOW });
        expect(out).toEqual({ status: 'disconnecting', removed: DISCONNECT_INLINE_REMOVALS, remaining: 5 });
    });

    it('a throttle mid-disconnect also keeps the token for the nightly run', async () => {
        await pushed(2);
        const { writer } = fakeWriter([], { throwOnRemove: new IntegrationRateLimitedError('https://x', 60_000, 429) });
        const out = await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => writer, now: () => NOW });
        expect(out).toEqual({ status: 'disconnecting', removed: 0, remaining: 2 });
        expect(currentDb.conn()?.revokedAt).toBeNull();
    });

    it('a REFUSED token can remove nothing: the connection ends at once and the events stay recorded', async () => {
        await pushed(2);
        const { writer } = fakeWriter([], { throwOnRemove: new IntegrationAuthError(401, 'https://x') });
        const out = await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => writer, now: () => NOW });
        expect(out).toEqual({ status: 'disconnected', removed: 0, left: 0 });
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_WITH_REMAINDER_REASON });
        expect(currentDb.mappings).toHaveLength(2);
    });

    it('the nightly run retries ONLY the removals, then finishes the disconnect', async () => {
        await pushed(2);
        const failing = String(currentDb.mappings[0].remoteEventId);
        await disconnectCalendar(ctx, 'google-calendar', {
            writerFor: () => fakeWriter([], { failRemove: new Set([failing]) }).writer, now: () => NOW,
        });

        const log: string[] = [];
        const generate = jest.fn();
        const out = await pushOneConnection(currentDb.run, identity, OPTS, {
            writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log), generate: generate as never,
            now: () => new Date(NOW.getTime() + 86_400_000),
        });
        expect(generate).not.toHaveBeenCalled();
        expect(log).toEqual([`remove:${failing.slice(0, 6)}`, 'token-at-delete:kept', `calendar-deleted:${OWN}`]);
        expect(out).toMatchObject({ kind: 'disconnect', finished: true, remaining: 0 });
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_REASON, disconnectRequestedAt: null });
    });

    it(`after ${DISCONNECT_RETRY_DAYS} days the token is dropped anyway, and what is left stays recorded`, async () => {
        await pushed(1);
        const stuck = String(currentDb.mappings[0].remoteEventId);
        const failRemove = new Set([stuck]);
        await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => fakeWriter([], { failRemove }).writer, now: () => NOW });

        const later = new Date(NOW.getTime() + DISCONNECT_RETRY_DAYS * 86_400_000);
        const out = await pushOneConnection(currentDb.run, identity, OPTS, { writerFor: () => fakeWriter([], { failRemove }).writer, now: () => later });
        expect(out).toMatchObject({ kind: 'disconnect', finished: true, remaining: 1 });
        expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_WITH_REMAINDER_REASON });
        expect(currentDb.mappings).toEqual([expect.objectContaining({ remoteEventId: stuck, state: 'PENDING_DELETE' })]);
    });

    it('inside the window a failing removal leaves the connection disconnecting for another night', async () => {
        await pushed(1);
        const failRemove = new Set([String(currentDb.mappings[0].remoteEventId)]);
        await disconnectCalendar(ctx, 'google-calendar', { writerFor: () => fakeWriter([], { failRemove }).writer, now: () => NOW });
        const out = await pushOneConnection(currentDb.run, identity, OPTS, {
            writerFor: () => fakeWriter([], { failRemove }).writer, now: () => new Date(NOW.getTime() + 86_400_000),
        });
        expect(out).toMatchObject({ kind: 'disconnect', finished: false, remaining: 1 });
        expect(currentDb.conn()?.revokedAt).toBeNull();
    });

    describe('changing the connection without signing in again', () => {
        it("taking only the deadlines out leaves a module's items, the calendar and the token", async () => {
            await pushed(2, { moduleFeeds: ['PM_WORK_ITEMS'] });
            const log: string[] = [];
            const out = await changeCalendarConnection(ctx, 'google-calendar', 'deadlines_off', { writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log), now: () => NOW });
            expect(out).toEqual({ removed: 2, remaining: 0 });
            expect(log.every((l) => l.startsWith('remove:'))).toBe(true);
            expect(currentDb.conn()).toMatchObject({ deadlinesEnabled: false, revokedAt: null, disconnectRequestedAt: null });
            expect(feed.stop).not.toHaveBeenCalled();
            expect(logEvent).toHaveBeenCalledWith(expect.anything(), ctx, expect.objectContaining({ action: 'CALENDAR_CONNECTION_CHANGED', metadata: { provider: 'google-calendar', change: 'deadlines_off', removed: 2, remaining: 0 } }));
        });

        it('with nothing else in the calendar, taking them out ends the connection', async () => {
            await pushed(1);
            const log: string[] = [];
            await changeCalendarConnection(ctx, 'google-calendar', 'deadlines_off', { writerFor: () => fakeWriter(log).writer, ownCalendarFor: fakeCalendars(log), now: () => NOW });
            expect(log.at(-1)).toBe(`calendar-deleted:${OWN}`);
            expect(currentDb.conn()).toMatchObject({ tokenEncrypted: '', revokedReason: DISCONNECTED_REASON });
        });

        it('an outage while they are taken out leaves them off, and the rest to the nightly run', async () => {
            await pushed(2, { moduleFeeds: ['PM_WORK_ITEMS'] });
            const { writer } = fakeWriter([], { throwOnRemove: new IntegrationRateLimitedError('https://x', 60_000, 429) });
            await expect(changeCalendarConnection(ctx, 'google-calendar', 'deadlines_off', { writerFor: () => writer, now: () => NOW })).resolves.toEqual({ removed: 0, remaining: 2 });
            expect(currentDb.conn()?.deadlinesEnabled).toBe(false);
        });

        it('puts them in on a connection made for a module', async () => {
            await pushed(0, { deadlinesEnabled: false, moduleFeeds: ['PM_WORK_ITEMS'] });
            await changeCalendarConnection(ctx, 'google-calendar', 'deadlines_on', { now: () => NOW });
            expect(currentDb.conn()?.deadlinesEnabled).toBe(true);
        });

        it.each([
            ['a calendar that was not deleted', 'recreate' as const, {}, 409],
            ['a connection being ended', 'deadlines_on' as const, { disconnectRequestedAt: NOW }, 409],
            ['a connection that has ended', 'deadlines_on' as const, { revokedAt: NOW, tokenEncrypted: '' }, 404],
        ])('is refused for %s', async (_label, change, over, status) => {
            currentDb = memoryDb(connection(over));
            await expect(changeCalendarConnection(ctx, 'google-calendar', change, { now: () => NOW })).rejects.toMatchObject({ status });
            expect(currentDb.writes).toEqual([]);
        });
    });
});
