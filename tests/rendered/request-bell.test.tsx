/**
 * Infleqt Audit 4Uk (#6454) — a person's own bell for one evidence request on
 * the request page (owner decisions 143-147).
 *
 *   - nothing shows until the server says what the bell is;
 *   - the button names the state; the menu offers Everything, Default and
 *     Nothing, and says what Default means for this person (on the request or
 *     not);
 *   - choosing one PUTs …/bell with that state and shows the server's answer;
 *     choosing the state already set sends nothing; a refusal is shown.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json') as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useTranslations: (ns: string) => {
            const hit = cache.get(ns);
            if (hit) return hit;
            const t = (key: string, params?: Record<string, unknown>) => {
                let v = walk(walk(en, ns), key);
                if (typeof v !== 'string') return key;
                if (params) {
                    v = (v as string).replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_m, p, one, other) =>
                        (Number(params[p]) === 1 ? one : other).replace(/#/g, String(params[p])),
                    );
                    for (const [p, val] of Object.entries(params)) v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
                }
                return v as string;
            };
            cache.set(ns, t);
            return t;
        },
        useLocale: () => 'en',
    };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/audits/requests',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@/lib/tenant-context-provider', () => ({
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
    useCurrentUserId: () => 'auditor-1',
}));
const toast = { success: jest.fn(), error: jest.fn(), info: jest.fn(), warning: jest.fn(), dismiss: jest.fn() };
jest.mock('@/components/ui/hooks', () => ({ ...jest.requireActual('@/components/ui/hooks'), useToast: () => toast }));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1024, height: 768, isMobile: false, isDesktop: true }),
}));
const swr = { data: undefined as unknown, mutate: jest.fn() };
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: () => swr }));

import { RequestBell } from '@/app/t/[tenantSlug]/(app)/audits/requests/_components/RequestBell';
import en from '../../messages/en.json';

const m = en.audits.evidenceRequests.bell;
const fetchMock = jest.fn();

beforeEach(() => {
    swr.data = undefined;
    swr.mutate.mockReset();
    fetchMock.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
    Object.values(toast).forEach((f) => f.mockReset());
});
afterEach(cleanup);

function openMenu() {
    fireEvent.click(screen.getByRole('button', { name: new RegExp(m.menuLabel) }));
}

describe('the request bell', () => {
    it('shows nothing until the server answers', () => {
        const { container } = render(<RequestBell requestId="r-1" />);
        expect(container).toBeEmptyDOMElement();
    });

    it('names the state, and says what Default means for somebody on the request and somebody not', () => {
        swr.data = { state: 'DEFAULT', onRequest: true };
        render(<RequestBell requestId="r-1" />);
        expect(screen.getByRole('button', { name: new RegExp(m.menuLabel) })).toHaveTextContent(m.state.DEFAULT);
        openMenu();
        expect(screen.getByText(m.hint.DEFAULT_ON_REQUEST)).toBeInTheDocument();
        expect(screen.getByText(m.option.ON)).toBeInTheDocument();
        expect(screen.getByText(m.option.OFF)).toBeInTheDocument();
        cleanup();
        swr.data = { state: 'OFF', onRequest: false };
        render(<RequestBell requestId="r-1" />);
        expect(screen.getByRole('button', { name: new RegExp(m.menuLabel) })).toHaveTextContent(m.state.OFF);
        openMenu();
        expect(screen.getByText(m.hint.DEFAULT_OFF_REQUEST)).toBeInTheDocument();
    });

    it('PUTs the chosen state and keeps the server’s answer', async () => {
        swr.data = { state: 'DEFAULT', onRequest: false };
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ state: 'ON', onRequest: false }) });
        render(<RequestBell requestId="r-1" />);
        openMenu();
        await act(async () => {
            fireEvent.click(screen.getByText(m.option.ON));
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/t/acme/audits/evidence-requests/r-1/bell');
        expect(init).toMatchObject({ method: 'PUT' });
        expect(JSON.parse(init.body)).toEqual({ state: 'ON' });
        expect(swr.mutate).toHaveBeenCalledWith({ state: 'ON', onRequest: false }, { revalidate: false });
        expect(toast.success).toHaveBeenCalledWith(m.saved.ON);
    });

    it('sends nothing for the state already set, and shows a refusal', async () => {
        swr.data = { state: 'OFF', onRequest: true };
        render(<RequestBell requestId="r-1" />);
        openMenu();
        await act(async () => {
            fireEvent.click(screen.getByText(m.option.OFF));
        });
        expect(fetchMock).not.toHaveBeenCalled();

        fetchMock.mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: { message: 'nope' } }) });
        openMenu();
        await act(async () => {
            fireEvent.click(screen.getByText(m.option.DEFAULT));
        });
        await waitFor(() => expect(toast.error).toHaveBeenCalled());
        expect(swr.mutate).not.toHaveBeenCalled();
    });
});
