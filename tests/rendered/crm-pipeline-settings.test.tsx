/**
 * CRM pipeline stage settings (Inflect Business P04.2c), rendered.
 *
 *   1. The pure parts: one move up or down names every open stage once, a
 *      retired stage's deals go to the stage before it unless chosen
 *      otherwise, and the server's dates become text.
 *   2. Moving a stage sends the whole new order with the version on screen.
 *   3. A stale version reloads the pipelines and says so; nothing is kept
 *      from the refused change.
 *   4. Adding, renaming (an outcome included) and creating a pipeline each
 *      ask for a name in one dialog and send the version.
 *   5. Retiring names where the deals go, and says how many moved; a refusal
 *      keeps the dialog open with the server's sentence.
 */
import * as React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';

jest.mock('next-intl', () => {
    const en = jest.requireActual('../../messages/en.json') as Record<string, unknown>;
    const resolve = (ns: string, key: string): unknown =>
        `${ns}.${key}`.split('.').reduce<unknown>(
            (o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined),
            en,
        );
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const hit = cache.get(ns);
        if (hit) return hit;
        const t = (key: string, params?: Record<string, unknown>) => {
            let v = resolve(ns, key);
            if (typeof v !== 'string') return key;
            if (params)
                for (const [p, val] of Object.entries(params))
                    v = (v as string).replace(new RegExp('\\{' + p + '\\}', 'g'), String(val));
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
    usePathname: () => '/t/acme/admin/crm',
    useSearchParams: () => new URLSearchParams(''),
}));

jest.mock('@/lib/tenant-context-provider', () => ({
    ...jest.requireActual('@/lib/tenant-context-provider'),
    useTenantContext: () => ({ tenantSlug: 'acme' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mockMutate = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (_path: string | null, options?: { fallbackData?: unknown }) => ({
        data: options?.fallbackData,
        error: undefined,
        isLoading: false,
        mutate: mockMutate,
    }),
}));

jest.mock('@/components/ui/combobox', () => ({
    Combobox: ({
        id,
        options,
        selected,
        setSelected,
    }: {
        id: string;
        options: Array<{ value: string; label: string }>;
        selected: { value: string } | null;
        setSelected: (o: { value: string; label: string } | null) => void;
    }) => (
        <select
            data-testid={id}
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

import { PipelineSettingsClient } from '@/app/t/[tenantSlug]/(app)/admin/crm/PipelineSettingsClient';
import {
    defaultRetireDestination,
    movedStageOrder,
    openStagesOf,
    pipelineSettingsOf,
    replacePipeline,
    type PipelineSettings,
} from '@/app/t/[tenantSlug]/(app)/admin/crm/pipeline-settings-ui';

function pipeline(over: Partial<PipelineSettings> = {}): PipelineSettings {
    return {
        id: 'p-1',
        name: 'Sales',
        isDefault: true,
        version: 4,
        stages: [
            { id: 's-new', name: 'New', kind: 'OPEN', position: 1, retiredAt: null },
            { id: 's-quote', name: 'Quote', kind: 'OPEN', position: 2, retiredAt: null },
            { id: 's-neg', name: 'Negotiation', kind: 'OPEN', position: 3, retiredAt: null },
            { id: 's-won', name: 'Won', kind: 'WON', position: null, retiredAt: null },
            { id: 's-lost', name: 'Lost', kind: 'LOST', position: null, retiredAt: null },
        ],
        retiredStages: [{ id: 's-old', name: 'Discovery', kind: 'OPEN', position: null, retiredAt: '2026-12-01T09:00:00.000Z' }],
        ...over,
    };
}

const fetchMock = jest.fn();

function answer(status: number, body: unknown) {
    fetchMock.mockResolvedValueOnce({ ok: status < 400, status, json: async () => body });
}

function refusal(status: number, reason: string, message: string) {
    answer(status, { error: { code: 'X', message, details: { reason } } });
}

function sent(call = 0): { url: string; method: string; body: unknown } {
    const [url, init] = fetchMock.mock.calls[call] as [string, { method: string; body: string }];
    return { url, method: init.method, body: JSON.parse(init.body) };
}

beforeEach(() => {
    fetchMock.mockReset();
    mockMutate.mockReset();
    (global as unknown as { fetch: unknown }).fetch = fetchMock;
});

describe('pipeline settings helpers', () => {
    const open = openStagesOf(pipeline());

    it('moves one stage one place and names every open stage once', () => {
        expect(movedStageOrder(open, 's-quote', -1)).toEqual(['s-quote', 's-new', 's-neg']);
        expect(movedStageOrder(open, 's-quote', 1)).toEqual(['s-new', 's-neg', 's-quote']);
        expect(movedStageOrder(open, 's-new', -1)).toBeNull();
        expect(movedStageOrder(open, 's-neg', 1)).toBeNull();
        expect(movedStageOrder(open, 's-won', 1)).toBeNull();
    });

    it("sends a retired stage's deals to the stage before it, else after it", () => {
        expect(defaultRetireDestination(open, 's-quote')).toBe('s-new');
        expect(defaultRetireDestination(open, 's-new')).toBe('s-quote');
        expect(defaultRetireDestination(open.slice(0, 1), 's-new')).toBeNull();
        expect(defaultRetireDestination(open, 's-missing')).toBeNull();
    });

    it("turns the server's dates into text and replaces a pipeline in place", () => {
        const view = pipelineSettingsOf({
            ...pipeline(),
            retiredStages: [{ id: 's-old', name: 'Discovery', kind: 'OPEN', position: null, retiredAt: new Date('2026-12-01T09:00:00.000Z') }],
        });
        expect(view.retiredStages[0].retiredAt).toBe('2026-12-01T09:00:00.000Z');
        const other = pipeline({ id: 'p-2', name: 'Renewals', isDefault: false });
        const renamed = pipeline({ name: 'Sales EU' });
        expect(replacePipeline([pipeline(), other], renamed).map((p) => p.name)).toEqual(['Sales EU', 'Renewals']);
        expect(replacePipeline([pipeline()], other).map((p) => p.id)).toEqual(['p-1', 'p-2']);
    });
});

describe('PipelineSettingsClient', () => {
    it('lists open stages in order, the outcomes and the retired stages', () => {
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        const card = screen.getByTestId('crm-pipeline-card');
        expect(within(card).getAllByTestId('crm-open-stage').map((li) => li.textContent?.split('Rename')[0])).toEqual([
            'New',
            'Quote',
            'Negotiation',
        ]);
        expect(within(card).getAllByTestId('crm-outcome-stage')).toHaveLength(2);
        expect(within(card).getByTestId('crm-retired-stages').textContent).toContain('Discovery');
        expect(screen.getByRole('button', { name: 'Move New up' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'Move Negotiation down' })).toBeDisabled();
        expect(screen.queryByRole('button', { name: 'Retire Won' })).toBeNull();
    });

    it('sends the whole new order with the version on screen, and keeps the answer', async () => {
        const moved = pipeline({ version: 5 });
        answer(200, moved);
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Move Quote up' }));
        });
        expect(sent()).toEqual({
            url: '/api/t/acme/admin/crm/pipelines/p-1/stage-order',
            method: 'PUT',
            body: { stageIds: ['s-quote', 's-new', 's-neg'], expectedVersion: 4 },
        });
        expect(mockMutate).toHaveBeenCalledWith({ items: [moved] }, { revalidate: false });
    });

    it('reloads on a stale version and says so', async () => {
        refusal(409, 'CRM_STALE_VERSION', 'This record changed.');
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: 'Move Quote down' }));
        });
        expect(mockMutate).toHaveBeenCalledTimes(1);
        expect(mockMutate).toHaveBeenCalledWith();
        expect(screen.getByTestId('crm-settings-notice').textContent).toMatch(/^Someone changed this pipeline/);
    });

    it('adds a stage with the version, from a dialog that closes when saved', async () => {
        answer(201, pipeline({ version: 5 }));
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        fireEvent.click(screen.getByTestId('crm-add-stage'));
        fireEvent.change(document.getElementById('crm-settings-name')!, { target: { value: '  Demo  ' } });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-settings-name-save')!);
        });
        expect(sent()).toEqual({
            url: '/api/t/acme/admin/crm/pipelines/p-1/stages',
            method: 'POST',
            body: { name: 'Demo', expectedVersion: 4 },
        });
        expect(document.getElementById('crm-settings-name')).toBeNull();
        expect(screen.getByTestId('crm-settings-notice').textContent).toBe('Saved.');
    });

    it('renames an outcome by its stage, starting from its name', async () => {
        answer(200, pipeline({ version: 5 }));
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Rename Won' }));
        const input = document.getElementById('crm-settings-name') as HTMLInputElement;
        expect(input.value).toBe('Won');
        fireEvent.change(input, { target: { value: 'Signed' } });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-settings-name-save')!);
        });
        expect(sent()).toEqual({ url: '/api/t/acme/admin/crm/stages/s-won', method: 'PATCH', body: { name: 'Signed', expectedVersion: 4 } });
    });

    it('creates a pipeline by name alone', async () => {
        answer(201, pipeline({ id: 'p-2', name: 'Renewals', isDefault: false, version: 1 }));
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        fireEvent.click(document.getElementById('crm-new-pipeline')!);
        fireEvent.change(document.getElementById('crm-settings-name')!, { target: { value: 'Renewals' } });
        await act(async () => {
            fireEvent.click(document.getElementById('crm-settings-name-save')!);
        });
        expect(sent()).toEqual({ url: '/api/t/acme/admin/crm/pipelines', method: 'POST', body: { name: 'Renewals' } });
        expect(mockMutate.mock.calls[0][0].items.map((p: PipelineSettings) => p.id)).toEqual(['p-1', 'p-2']);
    });

    it('retires a stage into the stage before it unless another is chosen, and says how many deals moved', async () => {
        answer(200, { pipeline: pipeline({ version: 5 }), migratedDeals: 2 });
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Retire Quote' }));
        const destination = screen.getByTestId('crm-retire-destination') as HTMLSelectElement;
        expect(destination.value).toBe('s-new');
        expect([...destination.options].map((o) => o.value)).toEqual(['__none', 's-new', 's-neg']);
        fireEvent.change(destination, { target: { value: 's-neg' } });
        expect(document.getElementById('crm-retire-confirm')!.textContent).toBe('Retire stage');
        await act(async () => {
            fireEvent.click(document.getElementById('crm-retire-confirm')!);
        });
        expect(sent()).toEqual({
            url: '/api/t/acme/admin/crm/stages/s-quote/retire',
            method: 'POST',
            body: { expectedVersion: 4, moveDealsToStageId: 's-neg' },
        });
        const notice = screen.getByTestId('crm-settings-notice').textContent ?? '';
        expect(notice).toMatch(/^Quote is retired\./);
        expect(notice).toMatch(/to Negotiation\.$/);
    });

    it("keeps the retire dialog open with the server's sentence when refused", async () => {
        refusal(400, 'CRM_STAGE_LAST_OPEN', 'A pipeline keeps at least one open stage.');
        render(<PipelineSettingsClient initial={[pipeline()]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Retire Negotiation' }));
        await act(async () => {
            fireEvent.click(document.getElementById('crm-retire-confirm')!);
        });
        expect(document.getElementById('crm-retire-error')!.textContent).toBe('A pipeline keeps at least one open stage.');
        expect(mockMutate).not.toHaveBeenCalled();
    });
});
