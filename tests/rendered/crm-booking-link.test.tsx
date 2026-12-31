/**
 * A customer's booking link (Inflect Business P08.3d), rendered.
 *
 *   Confirm      shows the held time on the host's clock and how long it is
 *                held, confirms with one post, and shows the new links once.
 *   Cancel       cancels with one post and gives no new link.
 *   Reschedule   lists the server's offered times a week at a time, never
 *                earlier than the first week, moves with the chosen start,
 *                and asks for a choice before moving.
 *   Refusals     are the page's own sentences, read by reason; a refusal
 *                that may have moved the booking reads it again, too many
 *                tries does not.
 *   Closed       a used or past link says what became of the meeting.
 *   Nothing      a link the server or the API will not open reads as one
 *                "opens nothing", and the server's answer reads nothing.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SWRConfig } from 'swr';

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

import BookingLinkClient from '@/app/crm-booking/[token]/BookingLinkClient';

const TOKEN = 'cbk_' + 'A'.repeat(43);
const API = `/api/crm-booking/${TOKEN}`;

type Purpose = 'CONFIRM' | 'RESCHEDULE' | 'CANCEL';
type Status = 'HELD' | 'CONFIRMED' | 'CANCELLED' | 'RESCHEDULED' | 'EXPIRED' | 'ATTENDED' | 'NO_SHOW';

function slot(startsAt: string, localDate: string, localTime: string) {
    return { startsAt, endsAt: new Date(Date.parse(startsAt) + 30 * 60_000).toISOString(), localDate, localTime };
}

function view(purpose: Purpose, status: Status, over: Record<string, unknown> = {}) {
    return {
        purpose,
        linkUsed: false,
        booking: {
            status,
            // 10:00–10:30 in Sofia (UTC+2 in January).
            startsAt: '2027-01-12T08:00:00.000Z',
            endsAt: '2027-01-12T08:30:00.000Z',
            timeZone: 'Europe/Sofia',
            scheduleLabel: 'Product demo',
            durationMinutes: 30,
            holdExpiresAt: status === 'HELD' ? '2027-01-05T14:00:00.000Z' : null,
        },
        upcoming: status === 'CONFIRMED',
        movedTo: null,
        can: { confirm: purpose === 'CONFIRM' && status === 'HELD', reschedule: false, cancel: purpose === 'CANCEL' && status === 'CONFIRMED' },
        slots: null,
        ...over,
    };
}

const WEEK_ONE = {
    state: 'OPEN',
    freshness: null,
    fromDate: '2027-01-11',
    days: 7,
    items: [slot('2027-01-13T09:00:00.000Z', '2027-01-13', '11:00'), slot('2027-01-14T12:00:00.000Z', '2027-01-14', '14:00')],
};
const WEEK_TWO = { ...WEEK_ONE, fromDate: '2027-01-18', items: [slot('2027-01-19T08:00:00.000Z', '2027-01-19', '10:00')] };

function rescheduleView(slots: Record<string, unknown> = WEEK_ONE) {
    return view('RESCHEDULE', 'CONFIRMED', { can: { confirm: false, reschedule: true, cancel: false }, slots });
}

const NEW_LINKS = [
    { purpose: 'RESCHEDULE', token: 'cbk_' + 'R'.repeat(43), expiresAt: '2027-01-12T08:00:00.000Z' },
    { purpose: 'CANCEL', token: 'cbk_' + 'C'.repeat(43), expiresAt: '2027-01-12T08:00:00.000Z' },
];

interface Answer {
    status: number;
    body: unknown;
}
const ok = (body: unknown): Answer => ({ status: 200, body });
const refused = (status: number, reason: string | null): Answer => ({
    status,
    body: { error: { code: 'CONFLICT', message: 'The server’s own English sentence.', details: reason ? { reason } : {} } },
});

let reads: Array<(url: string) => Answer>;
let posts: Array<(body: unknown) => Answer>;
let fetchMock: jest.Mock;

beforeEach(() => {
    reads = [];
    posts = [];
    fetchMock = jest.fn(async (url: string, init?: { method?: string; body?: string }) => {
        const method = init?.method ?? 'GET';
        const answer =
            method === 'GET'
                ? (reads.length > 1 ? reads.shift()! : reads[0])(url)
                : posts.shift()!(init?.body ? JSON.parse(init.body) : undefined);
        return { ok: answer.status >= 200 && answer.status < 300, status: answer.status, json: async () => answer.body };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
});

const getCalls = () => fetchMock.mock.calls.filter(([, init]) => (init?.method ?? 'GET') === 'GET').map(([url]) => url as string);
const postCalls = () => fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');

async function mount(opens = true) {
    render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <BookingLinkClient token={TOKEN} opens={opens} />
        </SWRConfig>,
    );
    await act(async () => {});
}

describe('a confirm link', () => {
    it('shows the held time on the host’s clock, confirms with one post and shows the new links once', async () => {
        reads.push(() => ok(view('CONFIRM', 'HELD')));
        posts.push(() =>
            ok({ view: { ...view('CONFIRM', 'CONFIRMED'), linkUsed: true, can: { confirm: false, reschedule: false, cancel: false } }, links: NEW_LINKS, replayed: false }),
        );
        await mount();

        expect(await screen.findByText('Confirm your meeting')).toBeInTheDocument();
        expect(document.getElementById('crm-booking-link-label')?.textContent).toBe('Product demo');
        expect(document.getElementById('crm-booking-link-when')?.textContent).toContain('10:00–10:30');
        expect(document.getElementById('crm-booking-link-zone')?.textContent).toContain('Europe/Sofia');
        // Held until 16:00 Sofia time.
        expect(document.getElementById('crm-booking-hold-until')?.textContent).toContain('16:00 (Europe/Sofia)');

        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-confirm-button')!);
        });

        expect(postCalls()).toHaveLength(1);
        const [url, init] = postCalls()[0];
        expect(url).toBe(API);
        expect(JSON.parse(init.body)).toEqual({});
        expect(document.getElementById('crm-booking-link-done')?.textContent).toBe('Your meeting is confirmed.');
        expect(document.getElementById('crm-booking-link-status')?.textContent).toBe('Confirmed');
        expect(screen.getByText('Keep these links. They are shown only now, and each works once.')).toBeInTheDocument();
        expect(document.getElementById('crm-booking-new-link-reschedule')?.textContent).toBe(`http://localhost/crm-booking/${'cbk_' + 'R'.repeat(43)}`);
        expect(document.getElementById('crm-booking-new-link-cancel')?.textContent).toBe(`http://localhost/crm-booking/${'cbk_' + 'C'.repeat(43)}`);
        // The answer is the booking as it now stands: it is not read again.
        expect(getCalls()).toEqual([API]);
        expect(document.getElementById('crm-booking-confirm-button')).toBeNull();
    });

    it('a used link shows what it did and gives no new link', async () => {
        reads.push(() => ok(view('CONFIRM', 'HELD')));
        posts.push(() => ok({ view: { ...view('CONFIRM', 'CONFIRMED'), linkUsed: true, can: { confirm: false, reschedule: false, cancel: false } }, links: [], replayed: true }));
        await mount();
        await screen.findByText('Confirm your meeting');

        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-confirm-button')!);
        });

        expect(document.getElementById('crm-booking-link-done')?.textContent).toContain('This link was already used.');
        expect(document.getElementById('crm-booking-new-links')).toBeNull();
    });

    it('a refusal is the page’s own sentence, and the booking is read again', async () => {
        reads.push(() => ok(view('CONFIRM', 'HELD')), () => ok({ ...view('CONFIRM', 'EXPIRED'), can: { confirm: false, reschedule: false, cancel: false } }));
        posts.push(() => refused(409, 'CRM_BOOKING_HOLD_EXPIRED'));
        await mount();
        await screen.findByText('Confirm your meeting');

        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-confirm-button')!);
        });
        await act(async () => {});

        expect(document.getElementById('crm-booking-link-refusal')?.textContent).toBe(
            'The hold on this time lapsed. Ask the person who sent the link for a new time.',
        );
        expect(screen.queryByText('The server’s own English sentence.')).toBeNull();
        expect(getCalls()).toEqual([API, API]);
        expect(document.getElementById('crm-booking-link-status')?.textContent).toBe('Hold lapsed');
        expect(document.getElementById('crm-booking-link-closed')?.textContent).toContain('The hold on this time lapsed before it was confirmed.');
    });

    it('too many tries asks to wait and reads nothing again', async () => {
        reads.push(() => ok(view('CONFIRM', 'HELD')));
        posts.push(() => refused(429, null));
        await mount();
        await screen.findByText('Confirm your meeting');

        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-confirm-button')!);
        });

        expect(document.getElementById('crm-booking-link-refusal')?.textContent).toBe('Too many tries. Wait a minute and try again.');
        expect(getCalls()).toEqual([API]);
        expect(document.getElementById('crm-booking-confirm-button')).not.toBeNull();
    });
});

describe('a cancel link', () => {
    it('cancels with one post and gives no new link', async () => {
        reads.push(() => ok(view('CANCEL', 'CONFIRMED')));
        posts.push(() => ok({ view: { ...view('CANCEL', 'CANCELLED'), linkUsed: true, can: { confirm: false, reschedule: false, cancel: false } }, links: [], replayed: false }));
        await mount();

        expect(await screen.findByText('Cancel your meeting')).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-cancel-button')!);
        });

        expect(JSON.parse(postCalls()[0][1].body)).toEqual({});
        expect(document.getElementById('crm-booking-link-done')?.textContent).toBe('Your meeting is cancelled.');
        expect(document.getElementById('crm-booking-new-links')).toBeNull();
    });
});

describe('a reschedule link', () => {
    it('lists offered times a week at a time, never before the first week', async () => {
        reads.push((url) => ok(rescheduleView(url.includes('fromDate=2027-01-18') ? WEEK_TWO : WEEK_ONE)));
        await mount();

        expect(await screen.findByText('Move your meeting')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '11:00' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: '14:00' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Earlier week' })).toBeDisabled();

        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Later week' }));
        });
        await act(async () => {});
        expect(getCalls()).toEqual([API, `${API}?fromDate=2027-01-18`]);
        expect(await screen.findByRole('button', { name: '10:00' })).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Earlier week' })).not.toBeDisabled();

        // Reading the first week again never answers: the week read before stays on screen meanwhile, never a loading line.
        fetchMock.mockImplementationOnce(() => new Promise(() => {}));
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Earlier week' }));
        });
        // Back at the first week, which is the server's own: no week is asked before it. SWR reads a week it holds again a frame later.
        await waitFor(() => expect(getCalls()).toEqual([API, `${API}?fromDate=2027-01-18`, API]));
        await act(async () => {});
        expect(screen.getByRole('button', { name: '11:00' })).toBeInTheDocument();
        expect(document.getElementById('crm-booking-slots')).not.toBeNull();
        expect(screen.getByRole('button', { name: 'Earlier week' })).toBeDisabled();
    });

    it('asks for a time before moving, then moves to the chosen start and shows the new links', async () => {
        reads.push(() => ok(rescheduleView()));
        posts.push(() =>
            ok({
                view: {
                    ...view('RESCHEDULE', 'RESCHEDULED'),
                    linkUsed: true,
                    can: { confirm: false, reschedule: false, cancel: false },
                    movedTo: { startsAt: '2027-01-14T12:00:00.000Z', endsAt: '2027-01-14T12:30:00.000Z', timeZone: 'Europe/Sofia' },
                },
                links: NEW_LINKS,
                replayed: false,
            }),
        );
        await mount();
        await screen.findByText('Move your meeting');

        fireEvent.click(document.getElementById('crm-booking-move')!);
        expect(document.getElementById('crm-booking-choose')?.textContent).toBe('Choose a new time.');
        expect(postCalls()).toHaveLength(0);

        fireEvent.click(screen.getByRole('button', { name: '14:00' }));
        expect(screen.getByRole('button', { name: '14:00' })).toHaveAttribute('aria-pressed', 'true');
        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-move')!);
        });

        expect(JSON.parse(postCalls()[0][1].body)).toEqual({ startsAt: '2027-01-14T12:00:00.000Z' });
        const done = document.getElementById('crm-booking-link-done')?.textContent ?? '';
        expect(done).toContain('Your meeting is moved to');
        expect(done).toContain('14:00–14:30 (Europe/Sofia)');
        expect(document.getElementById('crm-booking-new-link-cancel')).not.toBeNull();
    });

    it('a taken time reads the offered times again', async () => {
        reads.push(
            () => ok(rescheduleView()),
            () => ok(rescheduleView({ ...WEEK_ONE, items: [WEEK_ONE.items[1]] })),
        );
        posts.push(() => refused(409, 'CRM_BOOKING_SLOT_TAKEN'));
        await mount();
        await screen.findByText('Move your meeting');

        fireEvent.click(screen.getByRole('button', { name: '11:00' }));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-booking-move')!);
        });
        await act(async () => {});

        expect(document.getElementById('crm-booking-link-refusal')?.textContent).toBe('That time was just taken. Choose another.');
        expect(getCalls()).toHaveLength(2);
        expect(screen.queryByRole('button', { name: '11:00' })).toBeNull();
        expect(screen.getByRole('button', { name: '14:00' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('says why no time is offered when the calendar cannot be checked', async () => {
        reads.push(() => ok(rescheduleView({ ...WEEK_ONE, state: 'CALENDAR_NOT_FRESH', items: [] })));
        await mount();
        await screen.findByText('Move your meeting');

        expect(document.getElementById('crm-booking-slots-state')?.textContent).toBe(
            'The open times could not be checked just now. Try again in a minute.',
        );
        expect(document.getElementById('crm-booking-move')).toBeDisabled();
    });
});

describe('a link that can no longer act', () => {
    it('says the meeting moved, and where to', async () => {
        reads.push(() =>
            ok({
                ...view('RESCHEDULE', 'RESCHEDULED'),
                linkUsed: true,
                can: { confirm: false, reschedule: false, cancel: false },
                movedTo: { startsAt: '2027-01-14T12:00:00.000Z', endsAt: '2027-01-14T12:30:00.000Z', timeZone: 'Europe/Sofia' },
            }),
        );
        await mount();

        const closed = await screen.findByText(/This meeting was moved\./);
        expect(closed.textContent).toContain('It now takes place on');
        expect(closed.textContent).toContain('14:00–14:30 (Europe/Sofia)');
        expect(document.getElementById('crm-booking-move')).toBeNull();
    });

    it('says that a meeting which stands can no longer be moved, and how to cancel it (#7022)', async () => {
        reads.push(() => ok(view('RESCHEDULE', 'CONFIRMED')));
        await mount();

        const closed = await screen.findByText(/it can no longer be moved online/);
        expect(closed.textContent).toContain('cancel it with the link for cancelling');
        expect(document.getElementById('crm-booking-move')).toBeNull();
        expect(postCalls()).toEqual([]);
    });

    it('a link the server found opens nothing reads nothing', async () => {
        await mount(false);

        expect(screen.getByText('This link opens nothing')).toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('a link the API will not open reads as one that opens nothing', async () => {
        reads.push(() => refused(404, 'CRM_BOOKING_LINK_NOT_FOUND'));
        await mount();

        expect(await screen.findByText('This link opens nothing')).toBeInTheDocument();
        expect(document.getElementById('crm-booking-link-not-found')).not.toBeNull();
        expect(document.getElementById('crm-booking-link')).toBeNull();
    });

    it('a failed read offers to try again', async () => {
        reads.push(
            () => ({ status: 500, body: null }),
            () => ok(view('CONFIRM', 'HELD')),
        );
        await mount();

        expect(await screen.findByText('The meeting could not be read. Try again.')).toBeInTheDocument();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        });
        expect(await screen.findByText('Confirm your meeting')).toBeInTheDocument();
    });
});
