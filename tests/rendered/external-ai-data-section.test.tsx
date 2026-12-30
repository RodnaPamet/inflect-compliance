/**
 * "Business data and external AI" on Admin → AI features, against the real
 * `messages/en.json`:
 *
 *   - it says whether the transfer is confirmed, by whom and when, and names
 *     nobody once that person has left;
 *   - neither direction is one click: the dialog comes first, and cancelling it
 *     sends nothing;
 *   - the PUT carries exactly the choice, and a refusal is shown;
 *   - a failed read is an error, never "not confirmed".
 */
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    return {
        useTranslations: (ns?: string) => (key: string, values?: Record<string, string>) => {
            const dotted = ns ? `${ns}.${key}` : key;
            let cur: unknown = en;
            for (const part of dotted.split('.')) {
                cur = (cur as Record<string, unknown> | undefined)?.[part];
            }
            if (typeof cur !== 'string') return dotted;
            return cur.replace(/\{(\w+)\}/g, (_m, name: string) => values?.[name] ?? '');
        },
    };
});

jest.mock('next/navigation', () => ({
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: jest.fn(), back: jest.fn() }),
    usePathname: () => '/t/acme/admin/ai-features',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mutate = jest.fn(async () => undefined);
const swrState: { data: unknown; error: unknown; mutate: typeof mutate } = {
    data: undefined,
    error: undefined,
    mutate,
};
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => swrState }));

import {
    ExternalAiDataSection,
    type ExternalAiDataPayload,
} from '@/app/t/[tenantSlug]/(app)/admin/ai-features/ExternalAiDataSection';

const COPY = (require('../../messages/en.json') as { admin: { externalAiData: Record<string, string> } }).admin
    .externalAiData;
const URL = '/api/t/acme/admin/security-settings/external-ai-acknowledgement';

const NOT_CONFIRMED: ExternalAiDataPayload = { acknowledged: false, acknowledgedAt: null, acknowledgedBy: null };
const CONFIRMED: ExternalAiDataPayload = {
    acknowledged: true,
    acknowledgedAt: '2026-12-20T09:00:00.000Z',
    acknowledgedBy: 'Dana Petrova',
};

const fetchMock = jest.fn();
beforeEach(() => {
    swrState.data = undefined;
    swrState.error = undefined;
    mutate.mockClear();
    fetchMock.mockReset();
    fetchMock.mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    global.fetch = fetchMock as unknown as typeof fetch;
});

function arrange(data: ExternalAiDataPayload) {
    swrState.data = data;
    return render(<ExternalAiDataSection />);
}
const sent = () => JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string);

describe('Business data and external AI', () => {
    it('confirms only after the dialog, and sends exactly the choice', async () => {
        const user = userEvent.setup();
        arrange(NOT_CONFIRMED);
        expect(screen.getByTestId('external-ai-data-state')).toHaveTextContent(COPY.notConfirmed);
        expect(screen.getByTestId('external-ai-data-detail')).toHaveTextContent(COPY.stateNotConfirmed);

        await user.click(screen.getByTestId('external-ai-data-change'));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent(COPY.confirmDialogBody);
        expect(fetchMock).not.toHaveBeenCalled();

        await user.click(within(dialog).getByRole('button', { name: COPY.confirm }));
        await waitFor(() => expect(mutate).toHaveBeenCalled());
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(fetchMock.mock.calls[0]?.[0]).toBe(URL);
        expect((fetchMock.mock.calls[0]?.[1] as RequestInit).method).toBe('PUT');
        expect(sent()).toEqual({ acknowledged: true });
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    });

    it('says who confirmed it, and withdraws it the same way', async () => {
        const user = userEvent.setup();
        arrange(CONFIRMED);
        expect(screen.getByTestId('external-ai-data-state')).toHaveTextContent(COPY.confirmed);
        expect(screen.getByTestId('external-ai-data-detail')).toHaveTextContent('Confirmed by Dana Petrova on');

        await user.click(screen.getByTestId('external-ai-data-change'));
        const dialog = await screen.findByRole('dialog');
        await user.click(within(dialog).getByRole('button', { name: COPY.withdraw }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(sent()).toEqual({ acknowledged: false });
    });

    it('cancelling the dialog sends nothing', async () => {
        const user = userEvent.setup();
        arrange(NOT_CONFIRMED);
        await user.click(screen.getByTestId('external-ai-data-change'));
        await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }));
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('names nobody once the person who confirmed it has left', () => {
        arrange({ ...CONFIRMED, acknowledgedBy: null });
        expect(screen.getByTestId('external-ai-data-state')).toHaveTextContent(COPY.confirmed);
        expect(screen.getByTestId('external-ai-data-detail')).toHaveTextContent(
            'by somebody who is no longer a member of this workspace',
        );
    });

    it('shows a refusal in the server’s words, and does not claim the change', async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue({
            ok: false,
            status: 403,
            json: async () => ({ error: { code: 'FORBIDDEN', message: 'A person performs this.' } }),
        });
        arrange(NOT_CONFIRMED);
        await user.click(screen.getByTestId('external-ai-data-change'));
        await user.click(
            within(await screen.findByRole('dialog')).getByRole('button', { name: COPY.confirm }),
        );
        expect(await screen.findByTestId('external-ai-data-save-failed')).toHaveTextContent('A person performs this.');
        expect(mutate).not.toHaveBeenCalled();
    });

    it('a failed read is an error, never "not confirmed"', () => {
        swrState.error = new Error('nope');
        render(<ExternalAiDataSection />);
        expect(screen.getByText(COPY.loadFailed)).toBeInTheDocument();
        expect(screen.queryByTestId('external-ai-data-state')).not.toBeInTheDocument();
    });
});
