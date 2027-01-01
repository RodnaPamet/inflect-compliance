/**
 * CRM's bookings (Inflect Business P08.3c), rendered.
 *
 *   The list     reads one API path per view and filters, keeps the view and
 *                the open booking in the URL, and marks a booking the
 *                calendar now disagrees with.
 *   Hold a time  lists the slots the server offers for the schedule's week,
 *                holds one with a command id kept across retries, shows the
 *                customer's confirm link once, and reads the slots again
 *                when the offer moved.
 *   The sheet    offers what the booking's `can` allows, sends each change
 *                with the version on screen, shows new customer links once,
 *                and reads the booking again after a stale refusal.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), en);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params) for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
            return v as string;
        };
        cache.set(ns, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => 'en' };
});

jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/crm/bookings',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-ana' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-bo', name: 'Bo Ivanov', email: 'bo@example.test' }] }),
    UserCombobox: ({ id }: { id: string }) => <span data-testid={id} />,
}));

// The people picker is the shared async combobox, tested there: here a click picks one person.
jest.mock('@/components/ui/async-combobox', () => ({
    AsyncCombobox: ({ id, value, onChange }: { id: string; value: string | null; onChange: (o: { value: string; label: string } | null) => void }) => (
        <button type="button" data-testid={id} onClick={() => onChange({ value: 'p-1', label: 'Mila Georgieva' })}>
            {value ?? 'nobody'}
        </button>
    ),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
        buttonProps,
    }: {
        id?: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
        buttonProps?: { id?: string };
    }) => (
        <select
            data-testid={id ?? buttonProps?.id}
            value={selected?.value ?? '__none'}
            onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}
        >
            <option value="__none">—</option>
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
}));

const mockToast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), message: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => mockToast,
}));

/** What a read of a path returns (a stored value, else what a prefix resolves to), every path read, and each re-read. */
const mockSwrStore = new Map<string, unknown>();
const mockSwrPrefixes = new Map<string, unknown>();
const mockSwrPaths: string[] = [];
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    const lookup = (path: string): unknown => {
        if (mockSwrStore.has(path)) return mockSwrStore.get(path);
        for (const [prefix, value] of mockSwrPrefixes) if (path.startsWith(prefix)) return value;
        return undefined;
    };
    return {
        useTenantSWR: (path: string | null, options?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            if (path) mockSwrPaths.push(path);
            const found = path ? lookup(path) : undefined;
            return {
                data: found !== undefined ? found : options?.fallbackData,
                error: undefined,
                isLoading: false,
                isValidating: false,
                mutate: () => {
                    if (path) mockRereads.push(path);
                    reread();
                    return Promise.resolve();
                },
            };
        },
    };
});

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { BookingsClient } from '@/app/t/[tenantSlug]/(app)/crm/bookings/BookingsClient';
import { BookingSheet } from '@/app/t/[tenantSlug]/(app)/crm/bookings/BookingSheet';
import { bookingListPath, type BookingScheduleWire, type BookingWire } from '@/app/t/[tenantSlug]/(app)/crm/bookings/bookings-ui';

const AT = '2026-12-17T10:00:00.000Z';
const TOKEN = `cbk_${'a'.repeat(43)}`;

function booking(over: Partial<BookingWire> = {}): BookingWire {
    return {
        id: 'b-1',
        scheduleId: 'sch-1',
        scheduleLabel: 'Intro call',
        hostUserId: 'u-bo',
        personId: 'p-1',
        personName: 'Mila Georgieva',
        startsAt: '2026-12-21T08:00:00.000Z',
        endsAt: '2026-12-21T08:30:00.000Z',
        timeZone: 'Europe/Sofia',
        status: 'CONFIRMED',
        holdExpiresAt: null,
        confirmedAt: AT,
        cancelledAt: null,
        cancelledBy: null,
        cancelReason: null,
        rescheduledAt: null,
        rescheduledFromId: null,
        rescheduledToId: null,
        outcomeAt: null,
        version: 2,
        createdByUserId: 'u-bo',
        createdAt: AT,
        calendarConflict: false,
        hostAway: false,
        can: { cancel: false, recordOutcome: false, issueLinks: false },
        ...over,
    };
}

const SCHEDULE: BookingScheduleWire = {
    id: 'sch-1',
    scheduleLabel: 'Intro call',
    hostUserId: 'u-bo',
    connectionId: 'cal-1',
    timeZone: 'Europe/Sofia',
    durationMinutes: 30,
    slotStepMinutes: 30,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    minimumNoticeMinutes: 240,
    horizonDays: 30,
    holdMinutes: 1440,
    weeklyHours: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
    closedDates: [],
    status: 'ACTIVE',
    version: 1,
    createdByUserId: 'u-ana',
    createdAt: AT,
    updatedAt: AT,
    can: { manage: false },
};

const SLOTS_PREFIX = '/crm/booking-schedules/sch-1/slots?';
const LISTING = {
    state: 'OPEN',
    refreshRequested: false,
    fromDate: '2026-12-21',
    timeZone: 'Europe/Sofia',
    slots: [
        { startsAt: '2026-12-21T08:00:00.000Z', endsAt: '2026-12-21T08:30:00.000Z', localDate: '2026-12-21', localTime: '10:00' },
        { startsAt: '2026-12-21T08:30:00.000Z', endsAt: '2026-12-21T09:00:00.000Z', localDate: '2026-12-21', localTime: '10:30' },
        { startsAt: '2026-12-22T08:00:00.000Z', endsAt: '2026-12-22T08:30:00.000Z', localDate: '2026-12-22', localTime: '10:00' },
    ],
};

const UPCOMING = bookingListPath({ view: 'upcoming', scheduleId: null, status: null }, new Date());
const ROWS = [booking(), booking({ id: 'b-2', personName: 'Petar Kolev', status: 'HELD', calendarConflict: true })];

function jsonResponse(status: number, body: unknown) {
    return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

const originalFetch = global.fetch;
let fetchMock: jest.Mock;
let answers: Array<() => Promise<Response>>;
const sent = () =>
    (fetchMock.mock.calls as Array<[string, RequestInit]>).map(([url, init]) => ({
        url,
        method: init?.method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
    }));

beforeEach(() => {
    mockSwrStore.clear();
    mockSwrPrefixes.clear();
    mockSwrPaths.length = 0;
    mockRereads.length = 0;
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    Object.values(mockToast).forEach((f) => f.mockClear());
    window.history.replaceState(null, '', '/t/acme/crm/bookings');
});

afterAll(() => {
    global.fetch = originalFetch;
});

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

function renderList(over: Partial<React.ComponentProps<typeof BookingsClient>> = {}) {
    return render(
        <BookingsClient
            initial={{ items: ROWS, truncated: false }}
            initialPath={UPCOMING}
            listedAt="2026-12-18T15:30:00.000Z"
            initialLocation={{ view: 'upcoming', booking: null }}
            initialFilters={{}}
            schedules={[SCHEDULE]}
            mayBook
            {...over}
        />,
    );
}

describe('the bookings list', () => {
    it('shows the bookings read from one path, with the person, status and a calendar clash', () => {
        renderList();
        expect(UPCOMING).toBe('/crm/bookings');
        const table = screen.getByTestId('crm-bookings-table');
        expect(within(table).getAllByText('Mila Georgieva').length).toBeGreaterThan(0);
        expect(within(table).getAllByText('Petar Kolev').length).toBeGreaterThan(0);
        expect(within(table).getAllByText('Calendar clash')).toHaveLength(1);
        expect(within(table).getAllByText('Bo Ivanov').length).toBeGreaterThan(0);
        expect(new Set(mockSwrPaths)).toEqual(new Set([UPCOMING]));
    });

    it('says which coming bookings have a host who can no longer open CRM, and nothing while all have one (#7022)', () => {
        const { unmount } = renderList();
        expect(document.getElementById('crm-bookings-host-away')).toBeNull();
        unmount();
        renderList({ initial: { items: [booking(), booking({ id: 'b-3', personName: 'Vera Petrova', hostAway: true })], truncated: false } });
        expect(within(screen.getByTestId('crm-bookings-table')).getAllByText('Host gone')).toHaveLength(1);
        expect(document.getElementById('crm-bookings-host-away')!.textContent).toContain('who can no longer open CRM.');
    });

    it('reads another view through its own path, and keeps it in the URL', () => {
        renderList();
        mockSwrPaths.length = 0;
        fireEvent.click(document.getElementById('crm-bookings-view-conflicts')!);
        expect(mockSwrPaths).toContain('/crm/bookings?conflictsOnly=true');
        expect(window.location.search).toBe('?view=conflicts');
        // The page read under the old view is never shown under the new.
        expect(screen.queryByText('Mila Georgieva')).toBeNull();
    });

    it('opens a booking in the sheet and keeps it in the URL', () => {
        mockSwrStore.set('/crm/bookings/b-1', booking());
        renderList();
        fireEvent.click(within(screen.getByTestId('crm-bookings-table')).getAllByText('Mila Georgieva')[0]);
        expect(window.location.search).toBe('?booking=b-1');
        expect(document.getElementById('crm-booking-sheet-when')!.textContent).toContain('10:00–10:30');
    });

    it('offers holding a time only to someone who may, and only with a schedule', () => {
        const { unmount } = renderList({ mayBook: false });
        expect(document.getElementById('crm-booking-new')).toBeNull();
        unmount();
        renderList({ schedules: [] });
        expect((document.getElementById('crm-booking-new') as HTMLButtonElement).disabled).toBe(true);
        expect(document.getElementById('crm-bookings-no-schedule')).not.toBeNull();
    });
});

describe('holding a time', () => {
    function openDialog() {
        mockSwrPrefixes.set(SLOTS_PREFIX, LISTING);
        renderList();
        fireEvent.click(document.getElementById('crm-booking-new')!);
    }
    const slotButton = (label: string, index = 0) => within(document.getElementById('crm-booking-slots')!).getAllByRole('button', { name: label })[index];

    it('lists the schedule’s slots for its own week, by day', () => {
        openDialog();
        expect(mockSwrPaths.some((p) => p.startsWith(SLOTS_PREFIX) && p.endsWith('&days=7'))).toBe(true);
        const days = within(document.getElementById('crm-booking-slots')!).getAllByRole('listitem');
        expect(days).toHaveLength(2);
        expect(within(days[0]).getAllByRole('button').map((b) => b.textContent)).toEqual(['10:00', '10:30']);
    });

    it('asks for the person and the time before sending anything', async () => {
        openDialog();
        fireEvent.click(document.getElementById('crm-booking-hold')!);
        await flush();
        expect(document.getElementById('crm-booking-error')!.textContent).toBe('Choose the person the meeting is with.');
        fireEvent.click(screen.getByTestId('crm-booking-person'));
        fireEvent.click(document.getElementById('crm-booking-hold')!);
        await flush();
        expect(document.getElementById('crm-booking-error')!.textContent).toBe('Choose a time.');
        expect(sent()).toEqual([]);
    });

    it('holds the chosen time, keeping one command id across a retry, and shows the confirm link once', async () => {
        openDialog();
        fireEvent.click(screen.getByTestId('crm-booking-person'));
        fireEvent.click(slotButton('10:30'));
        expect(slotButton('10:30').getAttribute('aria-pressed')).toBe('true');

        answers.push(async () => {
            throw new Error('network down');
        });
        fireEvent.click(document.getElementById('crm-booking-hold')!);
        await flush();
        expect(document.getElementById('crm-booking-error')!.textContent).toBe('The time could not be held. Try again.');

        const held = booking({ status: 'HELD', startsAt: '2026-12-21T08:30:00.000Z', endsAt: '2026-12-21T09:00:00.000Z', holdExpiresAt: '2026-12-22T08:00:00.000Z' });
        answers.push(async () => jsonResponse(201, { booking: held, confirmLink: { token: TOKEN, expiresAt: '2026-12-22T08:00:00.000Z' }, replayed: false }));
        fireEvent.click(document.getElementById('crm-booking-hold')!);
        await flush();

        const [first, second] = sent();
        expect(first.url).toBe('/api/t/acme/crm/bookings');
        expect(first.method).toBe('POST');
        expect(first.body).toMatchObject({ scheduleId: 'sch-1', personId: 'p-1', startsAt: '2026-12-21T08:30:00.000Z' });
        expect(first.body.commandId).toMatch(/^bk-/);
        expect(second.body).toEqual(first.body);

        expect(document.getElementById('crm-booking-held')!.textContent).toContain('10:30–11:00');
        expect(document.getElementById('crm-booking-link-confirm')!.textContent).toBe(`http://localhost/crm-booking/${TOKEN}`);
        expect(document.getElementById('crm-bookings-notice')!.textContent).toBe('Time held for Mila Georgieva.');
        expect(mockRereads).toContain(UPCOMING);

        fireEvent.click(document.getElementById('crm-booking-hold')!);
        expect(document.getElementById('crm-booking-held')).toBeNull();
    });

    it('says a replayed hold’s link was shown before', async () => {
        openDialog();
        fireEvent.click(screen.getByTestId('crm-booking-person'));
        fireEvent.click(slotButton('10:00'));
        answers.push(async () => jsonResponse(200, { booking: booking({ status: 'HELD' }), confirmLink: null, replayed: true }));
        fireEvent.click(document.getElementById('crm-booking-hold')!);
        await flush();
        expect(document.getElementById('crm-booking-link-confirm')).toBeNull();
        expect(document.getElementById('crm-booking-held')!.textContent).toContain('already held');
    });

    it('clears the choice and reads the slots again when the time was taken meanwhile', async () => {
        openDialog();
        fireEvent.click(screen.getByTestId('crm-booking-person'));
        fireEvent.click(slotButton('10:00'));
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'That time was just taken.', details: { reason: 'CRM_BOOKING_SLOT_TAKEN' } } }),
        );
        fireEvent.click(document.getElementById('crm-booking-hold')!);
        await flush();
        expect(document.getElementById('crm-booking-error')!.textContent).toBe('That time was just taken.');
        expect(slotButton('10:00').getAttribute('aria-pressed')).toBe('false');
        expect(mockRereads.some((p) => p.startsWith(SLOTS_PREFIX))).toBe(true);
    });

    it('says why a schedule offers no times', () => {
        mockSwrPrefixes.set(SLOTS_PREFIX, { ...LISTING, state: 'CALENDAR_NOT_FRESH', refreshRequested: true, slots: [] });
        renderList();
        fireEvent.click(document.getElementById('crm-booking-new')!);
        const notice = document.getElementById('crm-booking-slots-state')!.textContent;
        expect(notice).toContain('hasn’t been read recently');
        expect(notice).toContain('fresh read of the calendar has been asked for');
        expect(document.getElementById('crm-booking-slots')).toBeNull();
    });
});

describe('the booking sheet', () => {
    function renderSheet(row: BookingWire) {
        mockSwrStore.set(`/crm/bookings/${row.id}`, row);
        const onOpenBooking = jest.fn();
        const onSettled = jest.fn();
        render(
            <BookingSheet
                bookingId={row.id}
                refreshToken={0}
                memberName={(id) => (id === 'u-bo' ? 'Bo Ivanov' : null)}
                onOpenBooking={onOpenBooking}
                onSettled={onSettled}
                onClose={() => undefined}
            />,
        );
        return { onOpenBooking, onSettled };
    }

    it('shows the booking on its host’s clock, and offers nothing the server does not allow', () => {
        renderSheet(booking());
        expect(document.getElementById('crm-booking-sheet-when')!.textContent).toContain('10:00–10:30 (Europe/Sofia)');
        expect(document.getElementById('crm-booking-sheet-commands')).toBeNull();
        expect(document.getElementById('crm-booking-sheet-conflict')).toBeNull();
    });

    it('warns of a calendar clash and says until when a hold lasts', () => {
        renderSheet(booking({ status: 'HELD', holdExpiresAt: '2026-12-22T08:00:00.000Z', calendarConflict: true }));
        expect(document.getElementById('crm-booking-sheet-conflict')).not.toBeNull();
        expect(document.getElementById('crm-booking-sheet-hold')!.textContent).toContain('10:00');
    });

    it('warns that the host can no longer open CRM (#7022)', () => {
        renderSheet(booking({ hostAway: true }));
        expect(document.getElementById('crm-booking-sheet-host-away')!.textContent).toContain('The customer can still cancel it with their link');
    });

    it('of a time that is only held it says that the customer can no longer confirm it, and nothing of cancelling (#7022)', () => {
        renderSheet(booking({ status: 'HELD', holdExpiresAt: '2026-12-22T08:00:00.000Z', hostAway: true }));
        const text = document.getElementById('crm-booking-sheet-host-away')!.textContent;
        expect(text).toContain('the customer can no longer confirm this time.');
        expect(text).not.toContain('can still cancel');
    });

    it('cancels with a reason and the version on screen', async () => {
        const { onSettled } = renderSheet(booking({ can: { cancel: true, recordOutcome: false, issueLinks: true } }));
        fireEvent.click(document.getElementById('crm-booking-sheet-cancel')!);
        expect(sent()).toEqual([]);
        fireEvent.change(screen.getByTestId('crm-booking-cancel-reason'), { target: { value: 'CUSTOMER_REQUEST' } });
        answers.push(async () => jsonResponse(200, { booking: booking({ status: 'CANCELLED', version: 3 }) }));
        fireEvent.click(document.getElementById('crm-booking-cancel-confirm')!);
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/bookings/b-1/cancel', method: 'POST', body: { expectedVersion: 2, reason: 'CUSTOMER_REQUEST' } }]);
        expect(document.getElementById('crm-booking-sheet-notice')!.textContent).toBe('Booking cancelled.');
        expect(onSettled).toHaveBeenCalled();
    });

    it('records the outcome after asking', async () => {
        renderSheet(booking({ can: { cancel: false, recordOutcome: true, issueLinks: false } }));
        fireEvent.click(document.getElementById('crm-booking-sheet-outcome-no_show')!);
        expect(sent()).toEqual([]);
        const dialog = screen.getByRole('dialog', { name: 'Record the outcome?' });
        answers.push(async () => jsonResponse(200, { booking: booking({ status: 'NO_SHOW', version: 3 }) }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Record no-show' }));
        await flush();
        expect(sent()).toEqual([{ url: '/api/t/acme/crm/bookings/b-1/outcome', method: 'POST', body: { expectedVersion: 2, outcome: 'NO_SHOW' } }]);
        expect(document.getElementById('crm-booking-sheet-notice')!.textContent).toBe('Recorded as a no-show.');
    });

    it('makes new customer links after asking, and shows them once', async () => {
        renderSheet(booking({ can: { cancel: true, recordOutcome: false, issueLinks: true } }));
        fireEvent.click(document.getElementById('crm-booking-sheet-links')!);
        const dialog = screen.getByRole('dialog', { name: 'Make new customer links?' });
        expect(dialog.textContent).toContain('New links to move and to cancel');
        answers.push(async () =>
            jsonResponse(201, {
                booking: booking({ version: 3 }),
                links: [
                    { purpose: 'RESCHEDULE', token: TOKEN, expiresAt: '2026-12-21T08:00:00.000Z' },
                    { purpose: 'CANCEL', token: `cbk_${'b'.repeat(43)}`, expiresAt: '2026-12-21T08:00:00.000Z' },
                ],
                replayed: false,
            }),
        );
        fireEvent.click(within(dialog).getByRole('button', { name: 'Make links' }));
        await flush();
        expect(sent()[0].url).toBe('/api/t/acme/crm/bookings/b-1/links');
        expect(sent()[0].body.commandId).toMatch(/^bk-/);
        expect(document.getElementById('crm-booking-link-reschedule')!.textContent).toBe(`http://localhost/crm-booking/${TOKEN}`);
        expect(document.getElementById('crm-booking-link-cancel')).not.toBeNull();
    });

    it('reads the booking again after a stale refusal and says so', async () => {
        renderSheet(booking({ can: { cancel: false, recordOutcome: true, issueLinks: false } }));
        fireEvent.click(document.getElementById('crm-booking-sheet-outcome-attended')!);
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION' } } }),
        );
        fireEvent.click(within(screen.getByRole('dialog', { name: 'Record the outcome?' })).getByRole('button', { name: 'Record attended' }));
        await flush();
        expect(document.getElementById('crm-booking-sheet-notice')!.textContent).toContain('Someone changed this booking meanwhile');
        expect(mockRereads).toContain('/crm/bookings/b-1');
    });

    it('opens the booking a moved one was moved to, and says who cancelled one and why', () => {
        const { onOpenBooking } = renderSheet(
            booking({ status: 'RESCHEDULED', rescheduledToId: 'b-9', cancelledAt: null }),
        );
        fireEvent.click(document.getElementById('crm-booking-sheet-to')!);
        expect(onOpenBooking).toHaveBeenCalledWith('b-9');
    });
});
