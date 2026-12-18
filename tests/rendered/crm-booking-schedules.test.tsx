/**
 * CRM's booking schedules page (Inflect Business P08.3c), rendered over an
 * active schedule, a paused one and an archived one.
 *
 *   1. The list says each schedule's host, calendar, meeting length, zone,
 *      weekly hours and state.
 *   2. Adding names a calendar and a host on it; rules the server would
 *      refuse are named here and nothing is sent.
 *   3. A change sends only what differs, with the version on screen, and the
 *      list reads again.
 *   4. A stale refusal closes the dialog, reloads the list and asks the
 *      person to make the change again.
 *   5. Pausing sends the status; archiving asks first.
 *   6. An archived schedule opens read-only.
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
    usePathname: () => '/t/acme/admin/crm/booking-schedules',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => {
    const context = { tenantSlug: 'acme', userId: 'u-ana' };
    const href = (path: string) => `/t/acme${path}`;
    const apiUrl = (path: string) => `/api/t/acme${path}`;
    return {
        ...jest.requireActual('@/lib/tenant-context-provider'),
        useTenantContext: () => context,
        useTenantHref: () => href,
        useTenantApiUrl: () => apiUrl,
    };
});

const mockSwrStore = new Map<string, unknown>();
const mockRereads: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => {
    const { useReducer } = jest.requireActual('react') as typeof import('react');
    return {
        useTenantSWR: (path: string | null, opts?: { fallbackData?: unknown }) => {
            const [, reread] = useReducer((n: number) => n + 1, 0);
            return {
                data: path && mockSwrStore.has(path) ? mockSwrStore.get(path) : opts?.fallbackData,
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

// The host picker is the shared people picker, tested there: here a click picks the calendar's assignee.
jest.mock('@/components/ui/user-combobox', () => ({
    useTenantMembers: () => ({ data: [{ id: 'u-host', name: 'Bo Ivanov', email: 'bo@example.test' }] }),
    UserCombobox: ({ id, selectedId, disabled, onChange }: { id: string; selectedId: string | null; disabled?: boolean; onChange: (id: string | null) => void }) => (
        <button type="button" data-testid={id} disabled={disabled} onClick={() => onChange('u-host')}>
            {selectedId ?? 'nobody'}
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
        buttonProps?: { id?: string; disabled?: boolean };
    }) => (
        <select
            data-testid={id ?? buttonProps?.id}
            disabled={buttonProps?.disabled}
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

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

import { BookingSchedulesClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/booking-schedules/BookingSchedulesClient';
import { SCHEDULES_LIST_PATH, type ScheduleWire } from '@/app/t/[tenantSlug]/(app)/admin/crm/booking-schedules/booking-schedule-ui';

const AT = '2026-12-17T10:00:00.000Z';

function schedule(over: Partial<ScheduleWire>): ScheduleWire {
    return {
        id: 'sch-1',
        scheduleLabel: 'Intro call',
        hostUserId: 'u-host',
        connectionId: 'cal-1',
        timeZone: 'Europe/Sofia',
        durationMinutes: 30,
        slotStepMinutes: 30,
        bufferBeforeMinutes: 0,
        bufferAfterMinutes: 10,
        minimumNoticeMinutes: 240,
        horizonDays: 30,
        holdMinutes: 1440,
        weeklyHours: [
            { weekday: 1, startMinute: 540, endMinute: 1020 },
            { weekday: 3, startMinute: 540, endMinute: 720 },
        ],
        closedDates: [],
        status: 'ACTIVE',
        version: 3,
        createdByUserId: 'u-ana',
        createdAt: AT,
        updatedAt: AT,
        can: { manage: true },
        ...over,
    };
}

const ACTIVE = schedule({});
const PAUSED = schedule({ id: 'sch-2', scheduleLabel: 'Demo', status: 'PAUSED', durationMinutes: 60 });
const RETIRED = schedule({ id: 'sch-3', scheduleLabel: 'Old call', status: 'RETIRED', can: { manage: false } });
const CALENDARS = [{ id: 'cal-1', label: 'Sales calendar', assigneeUserIds: ['u-host'] }];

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
    mockRereads.length = 0;
    answers = [];
    fetchMock = jest.fn(async () => {
        const next = answers.shift();
        if (!next) throw new Error('no answer left');
        return next();
    });
    global.fetch = fetchMock as unknown as typeof fetch;
});

afterAll(() => {
    global.fetch = originalFetch;
});

async function flush() {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

function renderPage(calendars = CALENDARS) {
    render(<BookingSchedulesClient initial={{ items: [ACTIVE, PAUSED, RETIRED] }} calendars={calendars} />);
}

const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(input(id), { target: { value } });

describe('CRM’s booking schedules', () => {
    it('lists each schedule with its host, calendar, rules, hours and state', () => {
        renderPage();
        const rows = within(document.getElementById('crm-booking-schedules-list')!).getAllByRole('listitem');
        expect(rows).toHaveLength(3);
        expect(rows[0].textContent).toContain('Intro call');
        expect(rows[0].textContent).toContain('Bo Ivanov');
        expect(rows[0].textContent).toContain('Sales calendar');
        expect(rows[0].textContent).toContain('Europe/Sofia');
        expect(rows[0].textContent).toContain('09:00–17:00');
        expect(rows[0].textContent).toContain('09:00–12:00');
        expect(rows[1].textContent).toContain('Paused');
        expect(rows[2].textContent).toContain('Archived');
    });

    it('offers no new schedule while no calendar is connected, and says why', () => {
        renderPage([]);
        expect((document.getElementById('crm-booking-schedules-add') as HTMLButtonElement).disabled).toBe(true);
        expect(document.getElementById('crm-booking-schedules-no-calendar')).not.toBeNull();
    });

    it('adds a schedule on a calendar and its host, after naming what the server would refuse', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-booking-schedules-add')!);
        // No name, no calendar: named here, nothing sent.
        fireEvent.click(document.getElementById('crm-booking-schedule-save')!);
        await flush();
        expect(sent()).toEqual([]);
        expect(document.getElementById('crm-booking-schedule-error')!.textContent).not.toBe('');

        type('crm-booking-schedule-label', 'Discovery call');
        fireEvent.change(screen.getByTestId('crm-booking-schedule-calendar'), { target: { value: 'cal-1' } });
        fireEvent.click(screen.getByTestId('crm-booking-schedule-host'));
        type('crm-booking-schedule-durationMinutes', '7');
        fireEvent.click(document.getElementById('crm-booking-schedule-save')!);
        await flush();
        expect(sent()).toEqual([]);
        expect(document.getElementById('crm-booking-schedule-error')!.textContent).toContain('Meeting length');

        type('crm-booking-schedule-durationMinutes', '45');
        answers.push(async () => jsonResponse(201, schedule({ id: 'sch-9', scheduleLabel: 'Discovery call' })));
        fireEvent.click(document.getElementById('crm-booking-schedule-save')!);
        await flush();
        const [post] = sent();
        expect(post.url).toBe('/api/t/acme/admin/crm/booking-schedules');
        expect(post.method).toBe('POST');
        expect(post.body).toMatchObject({ connectionId: 'cal-1', hostUserId: 'u-host', scheduleLabel: 'Discovery call', timeZone: 'Europe/Sofia', durationMinutes: 45 });
        expect(post.body.weeklyHours).toHaveLength(5);
        expect(document.getElementById('crm-booking-schedules-notice')!.textContent).toContain('Discovery call');
        expect(mockRereads).toContain(SCHEDULES_LIST_PATH);
    });

    it('sends only what changed, with the version on screen', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-booking-schedules-open-sch-1')!);
        // The calendar and host are fixed once a schedule exists.
        expect(screen.queryByTestId('crm-booking-schedule-calendar')).toBeNull();
        expect(document.getElementById('crm-booking-schedule-fixed')!.textContent).toContain('Sales calendar');
        type('crm-booking-schedule-bufferAfterMinutes', '15');
        answers.push(async () => jsonResponse(200, schedule({ bufferAfterMinutes: 15, version: 4 })));
        fireEvent.click(document.getElementById('crm-booking-schedule-save')!);
        await flush();
        expect(sent()).toEqual([
            { url: '/api/t/acme/admin/crm/booking-schedules/sch-1', method: 'PATCH', body: { expectedVersion: 3, bufferAfterMinutes: 15 } },
        ]);
        expect(mockRereads).toContain(SCHEDULES_LIST_PATH);
    });

    it('closes without sending when nothing changed', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-booking-schedules-open-sch-1')!);
        fireEvent.click(document.getElementById('crm-booking-schedule-save')!);
        await flush();
        expect(sent()).toEqual([]);
        expect(document.getElementById('crm-booking-schedule-label')).toBeNull();
    });

    it('reloads a schedule changed meanwhile and asks the person again', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-booking-schedules-open-sch-1')!);
        type('crm-booking-schedule-label', 'Intro call (new)');
        answers.push(async () =>
            jsonResponse(409, { error: { code: 'CONFLICT', message: 'Changed meanwhile.', details: { reason: 'CRM_STALE_VERSION' } } }),
        );
        fireEvent.click(document.getElementById('crm-booking-schedule-save')!);
        await flush();
        expect(sent()[0].body).toEqual({ expectedVersion: 3, scheduleLabel: 'Intro call (new)' });
        expect(document.getElementById('crm-booking-schedule-label')).toBeNull();
        expect(document.getElementById('crm-booking-schedules-notice')).not.toBeNull();
        expect(mockRereads).toContain(SCHEDULES_LIST_PATH);
    });

    it('pauses booking, and asks before archiving', async () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-booking-schedules-open-sch-1')!);
        answers.push(async () => jsonResponse(200, schedule({ status: 'PAUSED', version: 4 })));
        fireEvent.click(document.getElementById('crm-booking-schedule-pause')!);
        await flush();
        expect(sent()).toEqual([
            { url: '/api/t/acme/admin/crm/booking-schedules/sch-1', method: 'PATCH', body: { expectedVersion: 3, status: 'PAUSED' } },
        ]);

        fireEvent.click(document.getElementById('crm-booking-schedules-open-sch-2')!);
        expect(document.getElementById('crm-booking-schedule-resume')).not.toBeNull();
        fireEvent.click(document.getElementById('crm-booking-schedule-archive')!);
        await flush();
        expect(sent()).toHaveLength(1);
        const dialog = screen.getByRole('dialog', { name: 'Archive this schedule?' });
        answers.push(async () => jsonResponse(200, schedule({ id: 'sch-2', status: 'RETIRED', version: 4 })));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Archive schedule' }));
        await flush();
        expect(sent()[1]).toEqual({ url: '/api/t/acme/admin/crm/booking-schedules/sch-2', method: 'PATCH', body: { expectedVersion: 3, status: 'RETIRED' } });
    });

    it('opens an archived schedule read-only', () => {
        renderPage();
        fireEvent.click(document.getElementById('crm-booking-schedules-open-sch-3')!);
        expect(input('crm-booking-schedule-label').disabled).toBe(true);
        expect(document.getElementById('crm-booking-schedule-save')).toBeNull();
        expect(document.getElementById('crm-booking-schedule-pause')).toBeNull();
        expect(document.getElementById('crm-booking-schedule-archive')).toBeNull();
    });
});
