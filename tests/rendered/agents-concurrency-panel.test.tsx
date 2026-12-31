/**
 * #3484 — the concurrent-run cap, as an operator actually meets it.
 *
 * The enforcement is covered against a real database elsewhere. What a
 * rendered test can cover and nothing else does is the part where the two
 * values that mean OPPOSITE things have to survive a form:
 *
 *   - An EMPTY input means "nobody set a number", and the deployment's default
 *     holds. A `0` means "no agentic run may start". A control that initialised
 *     the empty state to `'0'`, or submitted `''` as `0`, would turn one into
 *     the other.
 *   - The PATCH body carries `null` for empty, not an omitted field: the route
 *     distinguishes clearing from setting, and a missing key would be neither.
 */
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';

jest.mock('next/navigation', () => ({
    useRouter: () => ({ refresh: jest.fn(), push: jest.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));

import { ConcurrencyPanel } from '@/app/t/[tenantSlug]/(app)/agents/AgentsClient';

const EN = jest.requireActual('../../messages/en.json') as Record<string, unknown>;

afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
});

function renderPanel(cap: number | null, inFlight = 0, canEdit?: boolean) {
    return render(
        <NextIntlClientProvider locale="en" messages={EN}>
            <ConcurrencyPanel cap={cap} defaultCap={2} inFlight={inFlight} tenantSlug="acme" canEdit={canEdit} />
        </NextIntlClientProvider>,
    );
}

function mockFetch(ok = true, body: unknown = { cap: 3 }) {
    const fn = jest.fn().mockResolvedValue({
        ok,
        json: async () => body,
    } as Response);
    global.fetch = fn as unknown as typeof fetch;
    return fn;
}

describe('the concurrent-run cap panel', () => {
    it('says which number holds, and how many runs count against it, when none is configured', () => {
        // Before launch gate H7 no number meant no limit, and nothing was counted.
        renderPanel(null, 1);
        expect(screen.getByTestId('agents-concurrency-state')).toHaveTextContent(
            'No number is set here, so the default of this installation holds: up to 2 at work at once, with 1 at work now. Runs that wait for a person do not count.',
        );
        // The input is EMPTY, not '2': what holds is not what somebody set.
        expect(screen.getByTestId('agents-concurrency-input')).toHaveValue(null);
    });

    it('says the cap and the count once one is set', () => {
        renderPanel(4, 2);
        const state = screen.getByTestId('agents-concurrency-state');
        expect(state).toHaveTextContent('4');
        expect(state).toHaveTextContent('2');
    });

    it('shows a cap of ZERO as zero, not as nothing set', () => {
        renderPanel(0, 0);
        const input = screen.getByTestId('agents-concurrency-input');
        expect(input).toHaveValue(0);
        expect(screen.getByTestId('agents-concurrency-state')).toHaveTextContent('0');
    });

    it('sends the typed cap as a number', async () => {
        const fetchMock = mockFetch();
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '3');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(url).toBe('/api/t/acme/admin/agents/concurrency');
        expect(init.method).toBe('PATCH');
        expect(JSON.parse(String(init.body))).toEqual({ cap: 3 });
    });

    it('sends NULL for an emptied input — clearing is a value, not an omission', async () => {
        const fetchMock = mockFetch();
        renderPanel(5);
        await userEvent.clear(screen.getByTestId('agents-concurrency-input'));
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        // `{ cap: null }`, and the assertion is on the PARSED body so an
        // omitted key fails rather than matching a substring.
        expect(JSON.parse(String(init.body))).toEqual({ cap: null });
    });

    it('sends ZERO for a typed 0 — the opposite instruction, and not null', async () => {
        const fetchMock = mockFetch();
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '0');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(String(init.body))).toEqual({ cap: 0 });
    });

    it('refuses a negative before it reaches the server', async () => {
        const fetchMock = mockFetch();
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '-2');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        expect(await screen.findByTestId('agents-concurrency-error')).toBeInTheDocument();
        // The server would refuse it too (a zod `min(0)` and a CHECK
        // constraint). Refusing here as well means the operator is told what
        // is wrong rather than reading a 400.
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('shows the SERVER\'s message when the save is refused', async () => {
        // Not a generic "something went wrong": the operator reads the
        // server's own sentence.
        mockFetch(false, { error: { code: 'BAD_REQUEST', message: 'The cap is refused for a reason' } });
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '5');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        expect(await screen.findByTestId('agents-concurrency-error')).toHaveTextContent(
            'The cap is refused for a reason',
        );
    });

    it('refuses a cap above the limit before it reaches the server, and says what the limit is (#4471)', async () => {
        // The route's rail used to be the only check, and its refusal reached
        // the operator as "Invalid request payload" with the limit nowhere on
        // the page.
        const fetchMock = mockFetch();
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '1001');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        expect(await screen.findByTestId('agents-concurrency-error')).toHaveTextContent(/\b1000\b/);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('accepts the limit itself', async () => {
        const fetchMock = mockFetch();
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '1000');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
        expect(JSON.parse(String(init.body))).toEqual({ cap: 1000 });
    });

    it('states the limit beside the input', () => {
        renderPanel(null);
        expect(screen.getByTestId('agents-concurrency-hint')).toHaveTextContent(/\b1000\b/);
    });

    it('shows a validation refusal\'s reasons, never "Invalid request payload" (#4471)', async () => {
        mockFetch(false, {
            error: {
                code: 'VALIDATION_ERROR',
                message: 'Invalid request payload',
                details: [{ path: ['cap'], code: 'invalid_type', message: 'Expected number, received string' }],
            },
        });
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '5');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        const error = await screen.findByTestId('agents-concurrency-error');
        expect(error).toHaveTextContent('Expected number, received string');
        expect(error).not.toHaveTextContent('Invalid request payload');
    });

    it('shows the edge\'s flat refusal rather than the generic save-failed text (#4471)', async () => {
        // The middleware answers an admin path it refuses with
        // `{ error: 'Admin access required' }` — a string, not the envelope.
        mockFetch(false, { error: 'Admin access required' });
        renderPanel(null);
        await userEvent.type(screen.getByTestId('agents-concurrency-input'), '5');
        await userEvent.click(screen.getByTestId('agents-concurrency-save'));

        expect(await screen.findByTestId('agents-concurrency-error')).toHaveTextContent('Admin access required');
    });

    it('names the monthly budget, so a refused run can be attributed to the right limit', () => {
        // Two limits refuse runs. An operator reading one panel has to be able
        // to tell which one stopped them.
        renderPanel(null);
        expect(screen.getByTestId('agents-concurrency')).toHaveTextContent(/budget/i);
    });

    it('shows a reader holding only the view key the cap, and no control to change it (#3710)', () => {
        // Setting the cap is a register-key write. A view-only reader (AUDITOR,
        // or AI_ADMIN) is told the state and offered nothing the PATCH route
        // would refuse.
        const fetchMock = mockFetch();
        renderPanel(4, 1, false);
        const state = screen.getByTestId('agents-concurrency-state');
        expect(state).toHaveTextContent('4');
        expect(state).toHaveTextContent('1');
        expect(screen.queryByTestId('agents-concurrency-input')).not.toBeInTheDocument();
        expect(screen.queryByTestId('agents-concurrency-save')).not.toBeInTheDocument();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
