/**
 * Starting an agent's profile from a persona, on the Behaviour tab (agent
 * personas, Step 4; `docs/agent-personas.md`, decisions D1, D2 and D4).
 *
 *   • the picker is offered only when the server says so, and only chooses;
 *   • it names the tools the agent is not granted and leads to the Tools tab;
 *   • the editor opens on the persona, leaves an ungranted tool out by name and
 *     turns down what depended on it;
 *   • the save posts to the adoption route with the persona version on screen;
 *   • a version says which persona it started from, and whether it was edited.
 */
import * as React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

jest.setTimeout(60_000);

let mockLocale: 'en' | 'bg' = 'en';
jest.mock('next-intl', () => {
    const catalogues = { en: require('../../messages/en.json'), bg: require('../../messages/bg.json') } as Record<string, unknown>;
    const walk = (root: unknown, path: string): unknown =>
        path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), root);
    const cache = new Map<string, (key: string, params?: Record<string, unknown>) => string>();
    const make = (ns: string) => {
        const id = `${mockLocale}:${ns}`;
        const hit = cache.get(id);
        if (hit) return hit;
        const root = walk(catalogues[mockLocale], ns);
        const t = (key: string, params: Record<string, unknown> = {}) => {
            const v = walk(root, key);
            if (typeof v !== 'string') return `MISSING ${ns}.${key}`;
            return Object.entries(params).reduce((s, [p, val]) => s.split(`{${p}}`).join(String(val)), v);
        };
        cache.set(id, t);
        return t;
    };
    return { useTranslations: (ns: string) => make(ns), useLocale: () => mockLocale };
});
jest.mock('next/navigation', () => ({
    useParams: () => ({ tenantSlug: 'acme' }),
    useRouter: () => ({ push: jest.fn(), replace: jest.fn(), back: jest.fn(), forward: jest.fn(), refresh: jest.fn(), prefetch: jest.fn() }),
    usePathname: () => '/t/acme/agents/agent-1',
    useSearchParams: () => new URLSearchParams(),
}));
jest.mock('@inflect/ui/components/ui/hooks/use-media-query', () => ({
    useMediaQuery: () => ({ device: 'desktop', width: 1280, height: 851, isMobile: false, isTablet: false, isDesktop: true }),
}));
const swr = jest.fn();
jest.mock('@/lib/hooks/use-tenant-swr', () => ({ useTenantSWR: (key: string | null) => swr(key) }));
jest.mock('@/lib/tenant-context-provider', () => ({
    useModules: () => ({ processCanvas: false }),
    useTenantHref: () => (path: string) => `/t/acme${path}`,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));
const toastSuccess = jest.fn();
const toastError = jest.fn();
jest.mock('@/components/ui/hooks', () => ({
    ...jest.requireActual('@/components/ui/hooks'),
    useToast: () => ({ error: toastError, success: toastSuccess }),
}));

import { BehaviourTab } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/BehaviourTab';
import type { PersonaOptions, ProfileVersionView, ProfileView } from '@/app/t/[tenantSlug]/(app)/agents/[agentId]/tabs/behaviour-types';
import { AGENT_PERSONAS, personaByKey, personaProfileInput } from '@/lib/agentic/personas';

type Copy = Record<string, never> & { persona: Record<string, string>; editor: Record<string, string> };
const EN = (jest.requireActual('../../messages/en.json') as { agents: { behaviour: Copy } }).agents.behaviour;
const BG = (jest.requireActual('../../messages/bg.json') as { agents: { behaviour: Copy } }).agents.behaviour;

const DRAFTING = personaByKey('control-drafting')!;
const RISK = personaByKey('risk-analysis')!;

/** The profile view of an agent with no profile, granted `tools`. */
function emptyView(tools: readonly string[], over: Partial<ProfileView> = {}): ProfileView {
    return {
        profile: null,
        versions: [],
        options: {
            tools: [...tools],
            skills: [...new Set(AGENT_PERSONAS.flatMap((p) => [...p.skills]))].map((name) => ({ origin: 'repository' as const, name, catalogueBytes: 100 })),
        },
        testRun: { available: false, reason: 'AGENT_NOT_READY' },
        personasOffered: true,
        limits: {
            instructionsMaxChars: 16_000,
            maxTurns: 50,
            rejectionReasonMaxChars: 1_000,
            skillCatalogueBudgetBytes: 2_048,
            compactionThreshold: { min: 10_000, maxByTier: { balanced: 150_000, deep: 150_000 }, engineDefaultByTier: { balanced: 30_000, deep: 30_000 } },
        },
        ...over,
    };
}

/** What `GET …/profile/personas` answers for that agent, built as the server builds it. */
function options(tools: readonly string[], over: Partial<PersonaOptions> = {}): PersonaOptions {
    return {
        blocked: null,
        fillsPurpose: false,
        personas: AGENT_PERSONAS.map((p) => ({
            key: p.key,
            version: p.version,
            line: p.line,
            domains: [...p.domains],
            intendedPurpose: p.intendedPurpose,
            input: personaProfileInput(p),
            ungrantedTools: p.toolNames.filter((t) => !tools.includes(t)),
            unavailableTools: p.toolNames.filter((t) => t === 'search_knowledge'),
        })),
        ...over,
    };
}

const fetchMock = jest.fn();
beforeEach(() => {
    mockLocale = 'en';
    for (const m of [swr, fetchMock, toastSuccess, toastError]) m.mockReset();
    global.fetch = fetchMock as unknown as typeof fetch;
});
afterEach(cleanup);

function renderTab(view: ProfileView, personas: PersonaOptions | 'error' = options([]), onOpenTools?: () => void, isValidating = false) {
    const mutate = jest.fn().mockResolvedValue(undefined);
    swr.mockImplementation((key: string) =>
        key.endsWith('/personas')
            ? { data: personas === 'error' ? undefined : personas, error: personas === 'error' ? new Error('no') : undefined, isValidating, mutate }
            : { data: view, error: undefined, mutate },
    );
    render(<BehaviourTab tenantSlug="acme" agentId="agent-1" retired={false} onOpenTools={onOpenTools} />);
    return { mutate };
}

async function openPicker() {
    await act(async () => {
        fireEvent.click(screen.getByTestId('behaviour-from-persona'));
    });
    return screen.findByTestId('behaviour-personas');
}

async function choose(key: string) {
    await openPicker();
    await act(async () => {
        fireEvent.click(screen.getByTestId(`behaviour-persona-${key}-use`));
    });
    return screen.getByTestId('behaviour-editor');
}

async function save() {
    await act(async () => {
        fireEvent.click(screen.getByTestId('behaviour-editor-save'));
    });
}
const sent = () => {
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    return { url, body: JSON.parse(init.body) as Record<string, unknown> & { edited: Record<string, unknown> } };
};

describe('the persona picker', () => {
    it.each([
        ['personas are off, or the caller may not adopt', { personasOffered: false }],
        ['the server predates it', { personasOffered: undefined }],
    ])('is not offered when %s, and asks for no persona', (_name, over) => {
        renderTab(emptyView([], over));
        expect(screen.queryByTestId('behaviour-from-persona')).toBeNull();
        expect(screen.getByTestId('behaviour-write')).toBeTruthy();
        expect(swr.mock.calls.map(([k]) => k)).not.toContain('/admin/agents/agent-1/profile/personas');
    });

    it('lists every persona with its line, areas and purpose, and the tools this agent lacks', async () => {
        const onOpenTools = jest.fn();
        const tools = RISK.toolNames.filter((t) => t !== 'propose_risks');
        renderTab(emptyView(tools), options(tools), onOpenTools);
        const list = await openPicker();
        expect(within(list).getAllByRole('listitem')).toHaveLength(AGENT_PERSONAS.length);
        expect(list.textContent).not.toContain('MISSING');
        const risk = screen.getByTestId('behaviour-persona-risk-analysis');
        expect(risk.textContent).toContain('Second line · Risk');
        expect(risk.textContent).toContain(RISK.intendedPurpose);
        expect(screen.getByTestId('behaviour-persona-risk-analysis-ungranted').textContent).toBe(
            "This agent is not granted 1 of this persona's 5 tools: propose_risks",
        );
        expect(screen.queryByTestId('behaviour-persona-purpose')).toBeNull();
        fireEvent.click(screen.getByTestId('behaviour-persona-open-tools'));
        expect(onOpenTools).toHaveBeenCalledTimes(1);
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('names no missing tool and no way to grant one when the agent has them all', async () => {
        const all = [...new Set(AGENT_PERSONAS.flatMap((p) => [...p.toolNames]))];
        renderTab(emptyView(all), options(all), jest.fn());
        const list = await openPicker();
        expect(list.innerHTML).not.toContain('-ungranted');
        expect(screen.queryByTestId('behaviour-persona-open-tools')).toBeNull();
    });

    it('names a tool this deployment does not offer, granted or not, and only for a persona that uses it', async () => {
        // Granted everything, so the line cannot be the missing-grant one.
        const all = [...new Set(AGENT_PERSONAS.flatMap((p) => [...p.toolNames]))];
        renderTab(emptyView(all), options(all), jest.fn());
        await openPicker();
        expect(screen.getByTestId('behaviour-persona-risk-analysis-unavailable').textContent).toBe(`${EN.persona.unavailable} search_knowledge`);
        expect(screen.queryByTestId('behaviour-persona-privacy-assessment-ungranted')).toBeNull();
        expect(screen.queryByTestId('behaviour-persona-evidence-collection-unavailable')).toBeNull();
    });

    it.each(['en', 'bg'] as const)('says in %s that a persona with no other source of its subject has nothing to review, never that it works without', async (locale) => {
        mockLocale = locale;
        const copy = (locale === 'en' ? EN : BG).persona;
        renderTab(emptyView([]), options([]));
        await openPicker();
        const lines = Object.fromEntries(
            AGENT_PERSONAS.map((p) => [p.key, screen.queryByTestId(`behaviour-persona-${p.key}-unavailable`)?.textContent ?? null]),
        );
        const withoutSearch = `${copy.unavailable} search_knowledge`;
        expect(lines).toEqual({
            'control-drafting': withoutSearch,
            'evidence-collection': null,
            'risk-analysis': withoutSearch,
            'compliance-monitoring': null,
            'privacy-assessment': copy.unavailableSubject,
            'ai-governance': copy.unavailableSubject,
            'third-party-risk': copy.unavailableSubject,
            'audit-evidence': withoutSearch,
        });
        expect((screen.getByTestId('behaviour-persona-ai-governance-use') as HTMLButtonElement).disabled).toBe(false);
    });

    it('says nothing of the kind where document search is offered', async () => {
        const all = options([]);
        renderTab(emptyView([]), { ...all, personas: all.personas.map((p) => ({ ...p, unavailableTools: [] })) });
        const list = await openPicker();
        expect(list.innerHTML).not.toContain('-unavailable');
        expect(list.textContent).not.toContain(EN.persona.unavailableSubject);
    });

    it.each(['en', 'bg'] as const)('says a persona reading only documents has nothing to review until search is granted (%s)', async (locale) => {
        mockLocale = locale;
        const copy = (locale === 'en' ? EN : BG).persona;
        const offered = (tools: readonly string[]) => {
            const all = options(tools);
            return { ...all, personas: all.personas.map((p) => ({ ...p, unavailableTools: [] })) };
        };
        const lines = () =>
            AGENT_PERSONAS.flatMap((p) => {
                const line = screen.queryByTestId(`behaviour-persona-${p.key}-ungranted-subject`);
                return line ? [[p.key, line.textContent]] : [];
            });

        renderTab(emptyView([]), offered([]));
        await openPicker();
        expect(lines()).toEqual(['privacy-assessment', 'ai-governance', 'third-party-risk'].map((key) => [key, copy.ungrantedSubject]));
        cleanup();

        renderTab(emptyView(['search_knowledge']), offered(['search_knowledge']));
        await openPicker();
        expect(lines()).toEqual([]);
        cleanup();

        // Not offered at all: a grant would not help, so only that is said.
        renderTab(emptyView([]), options([]));
        await openPicker();
        expect(lines()).toEqual([]);
    });

    it('says when saving files a purpose, and in Bulgarian shows the English sentence that is filed', async () => {
        mockLocale = 'bg';
        renderTab(emptyView([]), options([], { fillsPurpose: true }));
        const list = await openPicker();
        expect(screen.getByTestId('behaviour-persona-purpose').textContent).toContain(BG.persona.fillsPurpose);
        const filed = screen.getByTestId('behaviour-persona-risk-analysis-filed');
        expect([filed.getAttribute('lang'), filed.textContent]).toEqual(['en', RISK.intendedPurpose]);
        expect(list.textContent).not.toContain('MISSING');

        // Not twice for an English reader, and not where nothing would be filed.
        for (const [locale, fillsPurpose] of [['en', true], ['bg', false]] as const) {
            cleanup();
            mockLocale = locale;
            renderTab(emptyView([]), options([], { fillsPurpose }));
            await openPicker();
            expect([locale, screen.queryByTestId('behaviour-persona-risk-analysis-filed')]).toEqual([locale, null]);
        }
    });

    it('offers no choice the server would refuse, and a retry when the list does not load', async () => {
        renderTab(emptyView([]), options([], { blocked: 'PROFILE_EXISTS' }));
        await openPicker();
        expect((screen.getByTestId('behaviour-persona-risk-analysis-use') as HTMLButtonElement).disabled).toBe(true);
        cleanup();
        const { mutate } = renderTab(emptyView([]), 'error');
        await act(async () => {
            fireEvent.click(screen.getByTestId('behaviour-from-persona'));
        });
        expect(await screen.findByText(EN.persona.loadFailed)).toBeTruthy();
        mutate.mockClear();
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
        expect(mutate).toHaveBeenCalledTimes(1);
    });

    it('chooses nothing from an answer that is being read again', async () => {
        renderTab(emptyView([]), options([]), undefined, true);
        await openPicker();
        expect((screen.getByTestId('behaviour-persona-risk-analysis-use') as HTMLButtonElement).disabled).toBe(true);
    });

    it('closes, and so does the editor it opens, saving nothing', async () => {
        renderTab(emptyView(RISK.toolNames), options(RISK.toolNames));
        await choose('risk-analysis');
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: EN.editor.cancel }));
        });
        expect(screen.queryByTestId('behaviour-editor')).toBeNull();
        await openPicker();
        await act(async () => {
            fireEvent.click(screen.getByRole('button', { name: /close/i }));
        });
        await waitFor(() => expect(screen.queryByTestId('behaviour-personas')).toBeNull());
        expect(fetchMock).not.toHaveBeenCalled();
    });
});

describe('the editor, started from a persona', () => {
    // Every persona: one field sent differently would read as edited, and file no purpose.
    it.each(AGENT_PERSONAS.map((p) => [p.key, p] as const))('saves %s untouched, exactly as the server listed it', async (key, persona) => {
        const { mutate } = renderTab(emptyView(persona.toolNames), options(persona.toolNames, { fillsPurpose: true }));
        const editor = await choose(key);
        expect(screen.queryByTestId('behaviour-personas')).toBeNull();
        expect(within(editor).queryByTestId('behaviour-editor-lost')).toBeNull();
        expect((document.getElementById('behaviour-instructions') as HTMLTextAreaElement).value).toBe(persona.instructions);
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: 1, purposeFilled: true }) });
        await save();
        const { url, body } = sent();
        expect(url).toBe('/api/t/acme/admin/agents/agent-1/profile/personas');
        expect({ personaKey: body.personaKey, personaVersion: body.personaVersion }).toEqual({ personaKey: persona.key, personaVersion: persona.version });
        // Lists compared as sets: the save sorts them, and so does the mark's hash.
        const asSets = (v: Record<string, unknown>) =>
            JSON.parse(JSON.stringify(v, (_k, x) => (Array.isArray(x) ? [...x].map((e) => JSON.stringify(e)).sort() : x))) as unknown;
        const { memory, ...rest } = personaProfileInput(persona);
        // Memory that is off is not sent: absent reads as off at the save.
        expect(asSets(body.edited)).toEqual(
            asSets({ ...rest, compactionThresholdTokens: null, ...(memory.mode === 'OFF' ? {} : { memory }) }),
        );
        expect(toastSuccess).toHaveBeenCalledWith(EN.persona.savedWithPurpose);
        expect(mutate).toHaveBeenCalled();
        expect(screen.queryByTestId('behaviour-editor')).toBeNull();
    });

    it('leaves out what the agent lacks by name, with the recall and the proposals that needed it', async () => {
        const tools = ['list_controls', 'search_controls'];
        renderTab(emptyView(tools), options(tools));
        await choose('control-drafting');
        const lost = DRAFTING.toolNames.filter((t) => !tools.includes(t));
        expect(screen.getByTestId('behaviour-editor-lost').textContent).toBe(EN.persona.lost.replace('{items}', lost.join(', ')));
        expect(screen.getAllByRole('heading', { name: 'Start from Control drafting' }).length).toBeGreaterThan(0);
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: 1, purposeFilled: false }) });
        await save();
        const { edited } = sent().body;
        expect(edited.toolNames).toEqual(tools);
        expect(edited.outputKind).toBe('ANSWER_ONLY');
        expect(edited).not.toHaveProperty('memory');
        expect(toastSuccess).toHaveBeenCalledWith(EN.editor.saved);
    });

    it('takes the grants from the profile it edits, not from an older persona list', async () => {
        renderTab(emptyView(DRAFTING.toolNames), options([]));
        await choose('control-drafting');
        expect(screen.queryByTestId('behaviour-editor-lost')).toBeNull();
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ version: 1, purposeFilled: true }) });
        await save();
        const { edited } = sent().body;
        expect([edited.outputKind, (edited.memory as { mode: string }).mode]).toEqual(['ANSWER_AND_PROPOSALS', 'RECALL']);
    });

    it('keeps the text on a refusal, says why, and does not try again by itself', async () => {
        renderTab(emptyView(RISK.toolNames), options(RISK.toolNames));
        await choose('risk-analysis');
        const message = 'This persona has changed since you opened it. Open it again and check the new text before you adopt it.';
        fetchMock.mockResolvedValue({ ok: false, status: 409, json: async () => ({ error: { code: 'CONFLICT', message, details: { reason: 'PERSONA_VERSION_CHANGED' } } }) });
        await save();
        expect(screen.getByTestId('behaviour-editor-error').textContent).toBe(message);
        expect((document.getElementById('behaviour-instructions') as HTMLTextAreaElement).value).toBe(RISK.instructions);
        expect(fetchMock).toHaveBeenCalledTimes(1);
    });
});

describe('a version that started from a persona', () => {
    const version = (persona: ProfileVersionView['persona']): ProfileVersionView => ({
        id: 'ver-1', version: 1, status: 'APPROVED', instructions: 'Text.', instructionsHash: 'a'.repeat(64), toolNames: ['list_risks'],
        flow: null, flowStepsNotRun: [], subagents: [], skillRefs: [], modelTier: 'balanced', effort: 'medium', maxTurns: 10,
        compactionThresholdTokens: null, outputKind: 'ANSWER_ONLY', allowedTriggers: ['TEST_RUN'], author: { label: 'A', isViewer: false },
        submittedAt: null, decidedBy: null, decidedAt: null, rejectionReason: null, retiredAt: null, createdAt: '2026-12-21T08:00:00.000Z',
        canDecide: false, persona,
    });
    const shown = (persona: ProfileVersionView['persona']) => {
        renderTab(emptyView(['list_risks'], { versions: [version(persona)], personasOffered: false }));
        const text = screen.queryByTestId('behaviour-version-1-persona')?.textContent ?? null;
        cleanup();
        return text;
    };

    it('says which persona and version, and whether it was edited; a version written from nothing says nothing', () => {
        const mark = { key: 'risk-analysis', version: 1, catalogueVersion: 2 };
        expect([shown({ ...mark, edited: false }), shown({ ...mark, edited: true }), shown(null)]).toEqual([
            'Risk analysis, version 1, unchanged',
            'Risk analysis, version 1, edited',
            null,
        ]);
    });

    it('says the catalogue has a newer version only while the version in force is still the older persona', () => {
        const mark = { key: 'risk-analysis', version: 1, edited: false, catalogueVersion: 2 };
        const note = (persona: ProfileVersionView['persona'], status: ProfileVersionView['status'] = 'APPROVED') => {
            renderTab(emptyView(['list_risks'], { versions: [{ ...version(persona), status }], personasOffered: false }));
            const text = screen.queryByTestId('behaviour-in-force-persona-newer')?.textContent ?? null;
            cleanup();
            return text;
        };
        expect(note(mark)).toBe(EN.persona.newerVersion);
        expect([
            note({ ...mark, version: 2 }),
            note({ ...mark, catalogueVersion: null }),
            note({ ...mark, edited: true }),
            note(null),
            note(mark, 'DRAFT'),
        ]).toEqual([null, null, null, null, null]);
        mockLocale = 'bg';
        expect(note(mark)).toBe(BG.persona.newerVersion);
    });
});

describe('the persona copy', () => {
    it('names and describes every persona in both languages, and the English description is the persona’s own', () => {
        const keys = AGENT_PERSONAS.map((p) => p.key).sort();
        const about = EN.persona.about as unknown as Record<string, string>;
        expect(about).toEqual(Object.fromEntries(AGENT_PERSONAS.map((p) => [p.key, p.intendedPurpose])));
        const keysOf = (copy: Copy, part: 'name' | 'about') => Object.keys(copy.persona[part] as unknown as Record<string, string>).sort();
        expect(keysOf(BG, 'about')).toEqual(keys);
        // A name may outlive its persona, because old versions name it; in both languages alike.
        expect(keysOf(EN, 'name')).toEqual(expect.arrayContaining(keys));
        expect(keysOf(BG, 'name')).toEqual(keysOf(EN, 'name'));
    });
});
