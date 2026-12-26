/**
 * The PM settings' webhooks in the browser (Islestone module A37d; Islestone's
 * `tests/rendered/webhooks-settings.test.tsx`, sub-phase 5.2c, same licensor; its
 * owner decisions 653 to 658), with the copy of both languages over the real
 * reads and writes (only `fetch` is a stand-in):
 *
 *   - a webhook by its host and masked URL, its scope and its public events, and
 *     why one is on hold;
 *   - a new webhook, its form's refusals before anything is sent, and its signing
 *     secret shown once and gone when the dialog closes; a secret replaced;
 *   - a change sent on the version that was read; a delete sent only when the
 *     undo window closes; nothing read or offered without the key;
 *   - the delivery log: what answered, "Send again" as the server says of each
 *     delivery, one delivery with its attempts and payload, every failed one of a
 *     window sent again, and the status filter.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
import { Toaster } from 'sonner';
import { SWRConfig } from 'swr';

/** The copy of either language: `next-intl` is ESM, which jest cannot parse. These messages use `{name}` and one plural shape. */
let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const messages = { en: jest.requireActual('../../messages/en.json'), bg: jest.requireActual('../../messages/bg.json') } as Record<string, unknown>;
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    return {
        useLocale: () => mockLocale,
        useTranslations: (ns: string) => {
            const id = `${mockLocale}:${ns}`;
            const hit = cache.get(id);
            if (hit) return hit;
            const root = messages[mockLocale];
            const t = (key: string, params: Record<string, unknown> = {}) => {
                const v = `${ns}.${key}`.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
                if (typeof v !== 'string') return key;
                return v
                    .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, name: string, one: string, other: string) => (params[name] === 1 ? one : other).replace('#', String(params[name])))
                    .replace(/\{(\w+)\}/g, (block, name: string) => (name in params ? String(params[name]) : block));
            };
            cache.set(id, t);
            return t;
        },
    };
});
let mockQuery = '';
const mockReplace = jest.fn();
jest.mock('next/navigation', () => {
    const router = { push: jest.fn(), replace: (...args: unknown[]) => mockReplace(...args), refresh: jest.fn(), back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() };
    return { useParams: () => ({ tenantSlug: 'acme' }), useRouter: () => router, usePathname: () => '/t/acme/admin/pm/webhooks/w1', useSearchParams: () => new URLSearchParams(mockQuery) };
});

import { WebhookDeliveryLog } from '@/components/pm/webhooks/WebhookDeliveryLog';
import { WebhooksSettings } from '@/components/pm/webhooks/WebhooksSettings';
import { __resetPendingUndoToastsForTest } from '@/components/ui/hooks/use-toast-with-undo';
import { KeyboardShortcutProvider } from '@/lib/hooks/use-keyboard-shortcut';
import { getPermissionsForRole, withModuleRoles } from '@/lib/permissions';
import type { WebhookData, WebhookDeliveryData } from '@/lib/pm/webhooks/types';
import { TenantProvider } from '@/lib/tenant-context-provider';

const SECRET = `whsec_${'B'.repeat(43)}=`; // pragma: allowlist secret — a made-up secret of the right shape

const hook = (over: Partial<WebhookData> = {}): WebhookData => ({
    id: 'w1',
    name: 'Orders',
    urlHost: 'hooks.example.com',
    urlMasked: 'https://hooks.example.com/…',
    eventNames: ['WORK_ITEM_CREATED'],
    project: null,
    status: 'ENABLED',
    heldAt: null,
    holdReason: null,
    heldEventCount: 0,
    lastSucceededAt: null,
    previousSecretEndsAt: null,
    version: 3,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...over,
});
const delivery = (over: Partial<WebhookDeliveryData> = {}): WebhookDeliveryData => ({
    id: 'd1',
    webhookId: 'w1',
    deliveryKey: `whd_${'a'.repeat(32)}`,
    cause: 'EVENT',
    eventName: 'WORK_ITEM_CREATED',
    type: 'work_item.created',
    entityType: 'WorkItem',
    entityId: 'i1',
    status: 'FAILED',
    attemptCount: 1,
    nextAttemptAt: null,
    failureCode: 'HTTP_STATUS',
    httpStatus: 404,
    sentAgainFromId: null,
    occurredAt: '2026-12-01T10:00:00.000Z',
    createdAt: '2026-12-01T10:00:00.000Z',
    finishedAt: '2026-12-01T10:00:01.000Z',
    sendAgain: true,
    unseen: false,
    ...over,
});

interface Call {
    method: string;
    path: string;
    query: string;
    body: unknown;
    ifMatch: string | null;
}
/** Answers by `METHOD /path`; a function is asked each time. Everything else is a 404. */
function server(answers: Record<string, unknown>) {
    const calls: Call[] = [];
    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(String(input).replace(/^.*\/api\/t\/acme/, 'http://x'));
        const method = init?.method ?? 'GET';
        calls.push({ method, path: url.pathname, query: url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined, ifMatch: new Headers(init?.headers).get('If-Match') });
        const answer = answers[`${method} ${url.pathname}`];
        const refused = answer as { refuse?: string } | undefined;
        const status = answer === undefined ? 404 : refused?.refuse ? 422 : 200;
        const text = JSON.stringify(refused?.refuse ? { error: { code: 'BAD_REQUEST', message: refused.refuse } } : (answer ?? { error: { code: 'NOT_FOUND', message: 'Not found' } }));
        return { ok: status < 400, status, url: String(input), headers: new Headers(), json: async () => JSON.parse(text), text: async () => text } as Response;
    }) as unknown as typeof fetch;
    const sent = (method: string) => calls.filter((c) => c.method === method);
    return { calls, sent };
}

function show(ui: React.ReactElement) {
    const moduleRoles = { PM: 'ADMIN' };
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <TenantProvider
                value={{
                    userId: 'u-ana',
                    tenantId: 't-1',
                    tenantSlug: 'acme',
                    tenantName: 'Acme',
                    role: 'EDITOR',
                    membershipRole: 'EDITOR',
                    permissions: { canRead: true, canWrite: true, canAdmin: false, canAudit: false, canExport: true },
                    appPermissions: withModuleRoles(getPermissionsForRole('EDITOR'), moduleRoles as never),
                    modules: { processCanvas: false, pm: true },
                }}
            >
                <KeyboardShortcutProvider>{ui}</KeyboardShortcutProvider>
                <Toaster />
            </TenantProvider>
        </SWRConfig>,
    );
}
const listed = (...webhooks: WebhookData[]) => ({ webhooks, limit: 25 });
const card = (name: string) => screen.findByRole('region', { name });

beforeEach(() => {
    mockLocale = 'en';
    mockQuery = '';
    mockReplace.mockReset();
    __resetPendingUndoToastsForTest();
});
afterEach(() => {
    jest.useRealTimers();
});

describe('the PM webhooks', () => {
    it('lists each by its masked URL, its scope and its public events, and says why one is on hold, with no axe violations', async () => {
        server({
            'GET /pm/webhooks': listed(
                hook(),
                hook({ id: 'w2', name: 'Held', project: { id: 'p1', name: 'Launch', keyPrefix: 'LAU' }, heldAt: '2026-12-02T10:00:00.000Z', holdReason: 'URL_REFUSED', heldEventCount: 4 }),
            ),
        });
        const { container } = show(<WebhooksSettings canManage />);
        const orders = await card('Orders');
        for (const text of ['https://hooks.example.com/…', 'The whole workspace', 'work_item.created', 'On']) expect(within(orders).getByText(text)).toBeInTheDocument();
        expect(within(orders).getByRole('link', { name: 'Delivery log of Orders' })).toHaveAttribute('href', '/t/acme/admin/pm/webhooks/w1');
        const held = await card('Held');
        expect(within(held).getByText('Project Launch')).toBeInTheDocument();
        expect(within(held).getByTestId('pm-webhook-hold')).toHaveTextContent('4 events were not sent while on hold.');
        // On hold it is turned on again, and no test is offered.
        expect(within(held).getByRole('button', { name: 'Turn on Held' })).toBeInTheDocument();
        expect(within(held).queryByRole('button', { name: 'Send test: Held' })).toBeNull();
        expect(await axe(container)).toHaveNoViolations();
    });

    it('adds one, refusing in the form what it can, and shows the signing secret once', async () => {
        const { sent } = server({
            'GET /pm/webhooks': listed(),
            'GET /pm/projects': [{ id: 'p1', name: 'Launch', keyPrefix: 'LAU' }],
            'POST /pm/webhooks': { webhook: hook({ id: 'w9', name: 'CI' }), signingSecret: SECRET },
        });
        show(<WebhooksSettings canManage />);
        expect(await screen.findByText('No webhooks yet')).toBeInTheDocument();
        fireEvent.click(await screen.findByRole('button', { name: 'Webhook' }));
        const dialog = await screen.findByRole('dialog');
        const submit = () => fireEvent.click(within(dialog).getByRole('button', { name: 'Add webhook' }));
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'CI' } });
        fireEvent.change(within(dialog).getByLabelText(/^URL/), { target: { value: 'http://ci.example.com/hook' } });
        submit();
        expect(await within(dialog).findByText('The URL must start with https://.')).toBeInTheDocument();
        fireEvent.change(within(dialog).getByLabelText(/^URL/), { target: { value: ' https://ci.example.com/hook ' } });
        submit();
        expect(await within(dialog).findByText('Choose at least one event.')).toBeInTheDocument();
        fireEvent.click(within(dialog).getByRole('checkbox', { name: /work_item\.status_changed/ }));
        fireEvent.click(within(dialog).getByRole('radio', { name: 'One project' }));
        submit();
        expect(await within(dialog).findByText('Choose the project.')).toBeInTheDocument();
        expect(sent('POST')).toEqual([]);
        fireEvent.click(within(dialog).getByRole('radio', { name: 'The whole workspace' }));
        submit();
        expect(await screen.findByTestId('pm-webhook-secret')).toHaveTextContent(SECRET);
        expect(sent('POST').map((c) => c.body)).toEqual([{ name: 'CI', url: 'https://ci.example.com/hook', eventNames: ['WORK_ITEM_STATE_CHANGED'], projectId: null }]);
        fireEvent.click(screen.getByRole('button', { name: 'Done' }));
        await waitFor(() => expect(screen.queryByTestId('pm-webhook-secret')).toBeNull());
        expect(document.body.textContent).not.toContain(SECRET);
    });

    it('changes one on the version it was read at, from its whole URL, and keeps the refusal in the form', async () => {
        const answers: Record<string, unknown> = {
            'GET /pm/webhooks': listed(hook()),
            'GET /pm/webhooks/w1': hook({ url: 'https://hooks.example.com/T1/path', version: 5 }),
            'PATCH /pm/webhooks/w1': { refuse: 'The name is taken.' },
        };
        const { sent } = server(answers);
        show(<WebhooksSettings canManage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Edit Orders' }));
        const dialog = await screen.findByRole('dialog');
        expect(await within(dialog).findByDisplayValue('https://hooks.example.com/T1/path')).toBeInTheDocument();
        fireEvent.change(within(dialog).getByLabelText(/^Name/), { target: { value: 'Invoices' } });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
        expect(await within(dialog).findByText('The name is taken.')).toBeInTheDocument();
        expect(within(dialog).getByDisplayValue('Invoices')).toBeInTheDocument();
        expect(sent('PATCH')[0]).toMatchObject({ ifMatch: '"5"', body: { name: 'Invoices', url: 'https://hooks.example.com/T1/path', eventNames: ['WORK_ITEM_CREATED'], projectId: null } });
    });

    it('turns one off, sends a test and replaces a secret', async () => {
        const { sent } = server({
            'GET /pm/webhooks': listed(hook()),
            'PATCH /pm/webhooks/w1': hook({ status: 'DISABLED' }),
            'POST /pm/webhooks/w1/test': delivery({ cause: 'TEST' }),
            'POST /pm/webhooks/w1/secret': { webhook: hook(), signingSecret: SECRET },
        });
        show(<WebhooksSettings canManage />);
        fireEvent.click(await screen.findByRole('button', { name: 'Send test: Orders' }));
        expect(await screen.findByText('A test is on its way to Orders. See its delivery log.')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Turn off Orders' }));
        await waitFor(() => expect(sent('PATCH').map((c) => [c.ifMatch, c.body])).toEqual([['"3"', { status: 'DISABLED' }]]));
        fireEvent.click(screen.getByRole('button', { name: 'Replace secret: Orders' }));
        const dialog = await screen.findByRole('dialog');
        expect(dialog).toHaveTextContent('For 24 hours requests are signed with the new secret and the old one together');
        fireEvent.click(within(dialog).getByRole('button', { name: 'Replace secret' }));
        expect(await screen.findByTestId('pm-webhook-secret')).toHaveTextContent(SECRET);
        expect(sent('POST').map((c) => c.path)).toEqual(['/pm/webhooks/w1/test', '/pm/webhooks/w1/secret']);
    });

    it('deletes one only when the undo window closes', async () => {
        const { sent } = server({ 'GET /pm/webhooks': listed(hook()), 'DELETE /pm/webhooks/w1': { id: 'w1', deleted: true, cancelled: 0 } });
        show(<WebhooksSettings canManage />);
        const button = await screen.findByRole('button', { name: 'Delete Orders' });
        jest.useFakeTimers();
        fireEvent.click(button);
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Orders' })).toBeNull());
        expect(sent('DELETE')).toEqual([]);
        await act(async () => {
            await jest.advanceTimersByTimeAsync(6_000);
        });
        expect(sent('DELETE').map((c) => c.path)).toEqual(['/pm/webhooks/w1']);
    });

    it('reads and offers nothing without the key', async () => {
        const { calls } = server({ 'GET /pm/webhooks': listed(hook()) });
        show(<WebhooksSettings canManage={false} />);
        expect(screen.getByText('Only Owners and Admins can see and change webhooks.')).toBeInTheDocument();
        expect(screen.queryAllByRole('button')).toEqual([]);
        expect(calls).toEqual([]);
    });

    it('is written in Bulgarian, the events included', async () => {
        mockLocale = 'bg';
        server({ 'GET /pm/webhooks': listed(hook({ heldAt: '2026-12-02T10:00:00.000Z', holdReason: 'PROJECT_ARCHIVED', heldEventCount: 1 })) });
        show(<WebhooksSettings canManage />);
        const orders = await card('Orders');
        expect(within(orders).getByText('Временно спрян')).toBeInTheDocument();
        expect(within(orders).getByTestId('pm-webhook-hold')).toHaveTextContent('Временно спрян: проектът му е архивиран или изтрит. 1 събитие не е изпратено, докато е бил спрян.');
        fireEvent.click(screen.getByRole('button', { name: 'Уебхук' }));
        const dialog = await screen.findByRole('dialog');
        expect(within(dialog).getByRole('checkbox', { name: /checklist_section\.signed_off.*Заверен е раздел от контролен списък/ })).toBeInTheDocument();
        expect(within(dialog).getAllByRole('checkbox')).toHaveLength(36);
    });
});

describe("a webhook's delivery log", () => {
    const page = (...items: WebhookDeliveryData[]) => ({ items, pageInfo: { hasNextPage: false, nextCursor: null } });
    /** Inside the app shell's `main`, as the page is. */
    const log = (
        <main>
            <WebhookDeliveryLog webhookId="w1" canManage />
        </main>
    );

    it('says what answered and sends one again where the server offers it, with no axe violations', async () => {
        const { sent } = server({
            'GET /pm/webhooks/w1': hook(),
            'GET /pm/webhooks/w1/deliveries': page(delivery(), delivery({ id: 'd2', status: 'PENDING', sendAgain: false, httpStatus: null, failureCode: null, attemptCount: 0 }), delivery({ id: 'd3', httpStatus: null, failureCode: 'TIMED_OUT', sendAgain: false })),
            'POST /pm/webhook-deliveries/d1/send-again': { queued: 1, deliveryIds: ['d4'] },
        });
        const { container } = show(log);
        expect(await screen.findByText('Answered 404')).toBeInTheDocument();
        expect(screen.getByText('No answer in 10 seconds')).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        const again = screen.getAllByRole('button', { name: /^Send again the delivery of/ });
        expect(again).toHaveLength(1);
        fireEvent.click(again[0]!);
        expect(await screen.findByText('Queued to send again.')).toBeInTheDocument();
        expect(sent('POST').map((c) => c.path)).toEqual(['/pm/webhook-deliveries/d1/send-again']);
    });

    it('opens one delivery from the link, with its attempts and payload', async () => {
        mockQuery = 'delivery=d1';
        server({
            'GET /pm/webhooks/w1': hook(),
            'GET /pm/webhooks/w1/deliveries': page(delivery()),
            'GET /pm/webhook-deliveries/d1': {
                ...delivery(),
                attempts: [{ attemptNumber: 1, startedAt: '2026-12-01T10:00:00.000Z', finishedAt: '2026-12-01T10:00:01.000Z', httpStatus: 404, elapsedMs: 120, failureCode: 'HTTP_STATUS' }],
                payload: { type: 'work_item.created', data: { key: 'LAU-1' } },
            },
        });
        show(log);
        const sheet = await screen.findByTestId('pm-webhook-delivery');
        expect(await within(sheet).findByText('Answered 404, 120 ms')).toBeInTheDocument();
        expect(within(sheet).getByRole('region', { name: 'Payload' })).toHaveTextContent('"key": "LAU-1"');
        expect(within(sheet).getByText(`whd_${'a'.repeat(32)}`)).toBeInTheDocument();
    });

    it('says that a delivery was about a project one does not see, and shows nothing of it (8.4b)', async () => {
        mockQuery = 'delivery=d1';
        server({
            'GET /pm/webhooks/w1': hook(),
            'GET /pm/webhooks/w1/deliveries': page(delivery({ unseen: true })),
            'GET /pm/webhook-deliveries/d1': { ...delivery({ unseen: true, sendAgain: false }), attempts: [], payload: null },
        });
        show(log);
        const sheet = await screen.findByTestId('pm-webhook-delivery');
        expect(await within(sheet).findByText('This delivery was about a project you do not see, so what it carried is not shown.')).toBeInTheDocument();
        expect(within(sheet).queryByText('null')).toBeNull();
    });

    it('filters by status and sends every failed delivery of a window again', async () => {
        const { calls, sent } = server({
            'GET /pm/webhooks/w1': hook(),
            'GET /pm/webhooks/w1/deliveries': page(delivery()),
            'POST /pm/webhooks/w1/send-again': { queued: 2 },
        });
        show(log);
        await screen.findByText('Answered 404');
        fireEvent.click(screen.getByRole('radio', { name: 'Failed' }));
        await waitFor(() => expect(calls.filter((c) => c.query.includes('status=FAILED'))).not.toEqual([]));
        fireEvent.click(screen.getByRole('button', { name: 'Send again every failed delivery' }));
        const dialog = await screen.findByRole('dialog');
        fireEvent.click(within(dialog).getByRole('radio', { name: 'The last 7 days' }));
        fireEvent.click(within(dialog).getByRole('button', { name: 'Send again' }));
        expect(await screen.findByText('2 deliveries queued to send again.')).toBeInTheDocument();
        const window = sent('POST')[0]!.body as { from: string; to: string };
        expect(Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000)).toBe(7);
    });

    it('reads nothing without the key', () => {
        const { calls } = server({ 'GET /pm/webhooks/w1': hook() });
        show(<WebhookDeliveryLog webhookId="w1" canManage={false} />);
        expect(screen.getByText('Only Owners and Admins can see and change webhooks.')).toBeInTheDocument();
        expect(calls).toEqual([]);
    });
});
