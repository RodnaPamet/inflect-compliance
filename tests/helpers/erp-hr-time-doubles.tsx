/**
 * What the rendered tests of ERP's attendance and leave screens stand on
 * (Inflect Business P22.3): messages from the English catalogue, pickers as
 * plain controls, and an API made of stored answers that records every path
 * read and every change sent.
 */
import * as React from 'react';
import { act } from '@testing-library/react';
import en from '../../messages/en.json';
import type { HrAccess } from '@/lib/erp/hr/wire';

type Values = Record<string, unknown>;

function resolve(namespace: string, key: string): string {
    const found = `${namespace}.${key}`
        .split('.')
        .reduce<unknown>((at, part) => (at && typeof at === 'object' ? (at as Values)[part] : undefined), en);
    // An unknown key must fail the test, not read as itself.
    if (typeof found !== 'string') throw new Error(`no message ${namespace}.${key}`);
    return found;
}

const translators = new Map<string, (key: string, values?: Values) => string>();
export const intlDouble = {
    useLocale: () => 'en',
    useTranslations: (namespace: string) => {
        const known = translators.get(namespace);
        if (known) return known;
        const t = (key: string, values: Values = {}) =>
            resolve(namespace, key)
                .replace(/\{(\w+), plural, one \{([^}]*)\} other \{([^}]*)\}\}/g, (_, name: string, one: string, other: string) =>
                    (values[name] === 1 ? one : other).replace('#', String(values[name])),
                )
                .replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
        translators.set(namespace, t);
        return t;
    },
};

export const navigationDouble = {
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} }),
    usePathname: () => '/t/acme/erp/hr/attendance',
    useSearchParams: () => new URLSearchParams(''),
};

export const tenantDouble = {
    useTenantContext: () => ({ tenantSlug: 'acme', userId: 'u-hr' }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
};

export const asyncComboboxDouble = {
    AsyncCombobox: ({ id, value, onChange }: { id: string; value: string | null; onChange: (o: { value: string; label: string }) => void }) => (
        <button type="button" data-testid={id} onClick={() => onChange({ value: 'e-1', label: 'Mila Georgieva' })}>
            {value ?? 'nobody'}
        </button>
    ),
};

type Option = { value: string; label: string };
export const comboboxDouble = {
    Combobox: ({ id, options, selected, setSelected }: { id: string; options: Option[]; selected: Option | null; setSelected: (o: Option | null) => void }) => (
        <select data-testid={id} value={selected?.value ?? ''} onChange={(e) => setSelected(options.find((o) => o.value === e.target.value) ?? null)}>
            <option value="" />
            {options.map((o) => (
                <option key={o.value} value={o.value}>
                    {o.label}
                </option>
            ))}
        </select>
    ),
};

export const datePickerDouble = {
    DatePicker: ({ id, value, onChange }: { id: string; value: Date | null | undefined; onChange: (d: Date | null) => void }) => (
        <input
            data-testid={id}
            value={value ? `${value.getUTCFullYear()}-${String(value.getUTCMonth() + 1).padStart(2, '0')}-${String(value.getUTCDate()).padStart(2, '0')}` : ''}
            onChange={(e) => onChange(e.target.value ? new Date(`${e.target.value}T00:00:00.000Z`) : null)}
        />
    ),
};

const Through = ({ children }: { children: React.ReactNode }) => <>{children}</>;
export const tooltipDouble = {
    __esModule: true,
    Tooltip: Through,
    TooltipProvider: Through,
    InfoTooltip: ({ content }: { content: string }) => <span>{content}</span>,
    DynamicTooltipWrapper: Through,
};

/** The API: what a path answers, the paths read, the paths read again, and the changes sent. */
export const api = {
    stored: new Map<string, unknown>(),
    read: [] as string[],
    reread: [] as string[],
    sent: [] as Array<{ url: string; method: string; body: Record<string, unknown> }>,
    /** Answers to the next changes, in order. `lost` is a connection that dropped. */
    answers: [] as Array<'lost' | { status: number; reason?: string; message?: string; body?: unknown }>,
};

export const swrDouble = {
    useTenantSWR: (path: string | null) => {
        // As the real hook: an answer stays until it is read again, whatever the server holds by then.
        const [held, hold] = React.useState<{ path: string | null; data: unknown }>({ path: null, data: undefined });
        if (path) api.read.push(path);
        const current = held.path === path ? held : { path, data: path ? api.stored.get(path) : undefined };
        if (current !== held) hold(current);
        const data = current.data;
        return {
            data,
            error: undefined,
            isLoading: data === undefined,
            isValidating: false,
            mutate: () => {
                if (path) api.reread.push(path);
                hold({ path, data: path ? api.stored.get(path) : undefined });
                return Promise.resolve();
            },
        };
    },
};

export function resetApi(url: string): void {
    api.stored.clear();
    api.read.length = 0;
    api.reread.length = 0;
    api.sent.length = 0;
    api.answers.length = 0;
    window.localStorage.clear();
    window.history.replaceState(null, '', url);
    global.fetch = (async (target: string, init?: RequestInit) => {
        api.sent.push({ url: target, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : {} });
        const answer = api.answers.shift();
        if (!answer) throw new Error(`no answer left for ${target}`);
        if (answer === 'lost') throw new TypeError('Failed to fetch');
        const body = answer.reason ? { error: { code: 'CONFLICT', message: answer.message ?? 'Refused.', details: { reason: answer.reason } } } : (answer.body ?? {});
        return { ok: answer.status < 300, status: answer.status, json: async () => body } as Response;
    }) as unknown as typeof fetch;
}

/** Lets the sent change settle and the screen draw it. */
export async function settle(): Promise<void> {
    await act(async () => {
        await new Promise((r) => setTimeout(r, 0));
    });
}

export function hrAccess(over: Partial<HrAccess> = {}): HrAccess {
    return {
        view: true,
        manage: true,
        approve: true,
        team: true,
        payroll: false,
        bank: false,
        medical: false,
        handoffOpen: true,
        timeApprovalOpen: true,
        ...over,
    } as HrAccess;
}
