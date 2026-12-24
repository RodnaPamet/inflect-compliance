/**
 * The PM module's Forms page and a form's page (Islestone module A8c),
 * rendered: the open forms by project, each linking to its page; a send
 * through a form (one POST of what the schema admits), its confirmation and
 * short reference; and the server's refusal kept on the form. Queries by
 * role and label; jest-axe on each page.
 */
import userEvent from '@testing-library/user-event';
import * as React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { axe } from 'jest-axe';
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

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), refresh: mockRefresh, back: jest.fn(), forward: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/admin/pm/teams',
    useSearchParams: () => new URLSearchParams(),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

jest.mock('@/components/ui/tooltip', () => ({
    __esModule: true,
    Tooltip: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    TooltipProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

// ─── sonner: the undo toast's factory captured, the plain toasts recorded ───
interface CustomCall {
    id: number;
    factory: (id: number) => React.ReactElement;
}
const mockCustomCalls: CustomCall[] = [];
const mockToasts: Array<{ kind: string; message: string }> = [];
jest.mock('sonner', () => {
    let next = 1;
    const record = (kind: string) => (message: string) => {
        mockToasts.push({ kind, message: String(message) });
        return next++;
    };
    const toast = Object.assign(record('message'), {
        success: record('success'),
        error: record('error'),
        info: record('info'),
        warning: record('warning'),
        custom: (factory: (id: number) => React.ReactElement) => {
            const id = next++;
            mockCustomCalls.push({ id, factory });
            return id;
        },
        dismiss: (id: string | number) => id,
    });
    return { toast, Toaster: () => null };
});

/** The reads: tenant-relative path → body (a function answers per call). */
const mockReads: Record<string, unknown> = {};
jest.mock('@/lib/api-client', () => ({
    ...jest.requireActual('@/lib/api-client'),
    apiGet: async (url: string) => {
        const path = url.replace(/^\/api\/t\/acme/, '');
        if (!(path in mockReads)) throw new Error(`unexpected read ${path}`);
        const body = mockReads[path];
        if (body instanceof Error) throw body;
        return typeof body === 'function' ? (body as () => unknown)() : body;
    },
}));

const mockSend = jest.fn();
jest.mock('@/lib/pm/data/api-client', () => ({
    ...jest.requireActual('@/lib/pm/data/api-client'),
    pmSend: (...args: unknown[]) => mockSend(...args),
}));

import { ApiClientError } from '@/lib/api-client';
import { FormsView } from '@/components/pm/intake/FormsView';
import { IntakeFormPage } from '@/components/pm/intake/IntakeFormPage';
import type { OpenIntakeForm } from '@/lib/pm/intake/types';

const BUGS: OpenIntakeForm = {
    id: 'form-1',
    projectId: 'p-1',
    projectName: 'Islands',
    projectKeyPrefix: 'ISL',
    name: 'Bug report',
    definitionVersion: 2,
    definition: {
        requester: { name: 'OFF', email: 'OFF' },
        intro: 'Tell us what broke.',
        confirmation: 'Thanks, the team reads every report.',
        fields: [{ id: 'f1', kind: 'SHORT_TEXT', label: 'Browser', required: true, customFieldId: null }],
    },
};
const IDEAS: OpenIntakeForm = { ...BUGS, id: 'form-2', name: 'Ideas', definition: { ...BUGS.definition, intro: '', fields: [] } };
const HARBOUR: OpenIntakeForm = { ...IDEAS, id: 'form-3', projectId: 'p-2', projectName: 'Harbour', projectKeyPrefix: 'HAR', name: 'Berth request' };

function renderPage(ui: React.ReactElement) {
    return render(
        <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
            <main>{ui}</main>
        </SWRConfig>,
    );
}

beforeEach(() => {
    for (const k of Object.keys(mockReads)) delete mockReads[k];
    mockSend.mockReset();
});

describe('Forms', () => {
    it('lists the open forms by project, each linking to its page, with no axe violations', async () => {
        mockReads['/pm/intake/open-forms'] = [BUGS, IDEAS, HARBOUR];
        const { container } = renderPage(<FormsView title="Forms" initialForms={[BUGS, IDEAS, HARBOUR]} />);
        const islands = screen.getByRole('region', { name: 'Islands (ISL)' });
        expect(within(islands).getByRole('link', { name: 'Bug report' })).toHaveAttribute('href', '/t/acme/pm/forms/form-1');
        expect(within(islands).getByText('Tell us what broke.')).toBeInTheDocument();
        expect(within(islands).getByRole('link', { name: 'Ideas' })).toHaveAttribute('href', '/t/acme/pm/forms/form-2');
        const harbour = screen.getByRole('region', { name: 'Harbour (HAR)' });
        expect(within(harbour).getByRole('link', { name: 'Berth request' })).toHaveAttribute('href', '/t/acme/pm/forms/form-3');
        expect(await axe(container)).toHaveNoViolations();
    });

    it('says when there is no form to send through', async () => {
        mockReads['/pm/intake/open-forms'] = [];
        renderPage(<FormsView title="Forms" initialForms={[]} />);
        expect(screen.getByText('No forms to send a request through yet')).toBeInTheDocument();
    });
});

describe("a form's page", () => {
    it('sends a request, then shows the confirmation and its reference', async () => {
        mockSend.mockResolvedValue({ id: 'cmabcdefgh12345678', status: 'PENDING' });
        const { container } = renderPage(<IntakeFormPage form={BUGS} />);
        expect(screen.getByRole('heading', { level: 1, name: 'Bug report' })).toBeInTheDocument();
        expect(await axe(container)).toHaveNoViolations();
        const form = screen.getByRole('form', { name: 'Request form' });
        await userEvent.type(within(form).getByLabelText(/^Title/), 'Crash on save');
        await userEvent.type(within(form).getByLabelText(/^Browser/), 'Firefox');
        await userEvent.click(within(form).getByRole('button', { name: 'Send request' }));
        await waitFor(() =>
            expect(mockSend).toHaveBeenCalledWith('POST', '/api/t/acme/pm/intake/forms/form-1/requests', expect.objectContaining({ title: 'Crash on save', answers: { f1: 'Firefox' } }), {}),
        );
        const status = await screen.findByRole('status');
        expect(status).toHaveTextContent('Thanks, the team reads every report.');
        expect(status).toHaveTextContent('Reference: 12345678');
        expect(within(status).getByRole('link', { name: 'All forms' })).toHaveAttribute('href', '/t/acme/pm/forms');
        await userEvent.click(within(status).getByRole('button', { name: 'Send another' }));
        expect(screen.getByRole('form', { name: 'Request form' })).toBeInTheDocument();
    });

    it("keeps the request on the form when the server refuses it", async () => {
        mockSend.mockRejectedValue(new ApiClientError('Request failed with status 404', 'NOT_FOUND', 404, undefined, undefined, 'Form not found'));
        renderPage(<IntakeFormPage form={IDEAS} />);
        const form = screen.getByRole('form', { name: 'Request form' });
        await userEvent.type(within(form).getByLabelText(/^Title/), 'A dark mode');
        await userEvent.click(within(form).getByRole('button', { name: 'Send request' }));
        expect(await within(form).findByRole('alert')).toHaveTextContent('Form not found');
        expect(within(form).getByLabelText(/^Title/)).toHaveValue('A dark mode');
        expect(screen.queryByRole('status')).toBeNull();
    });
});
