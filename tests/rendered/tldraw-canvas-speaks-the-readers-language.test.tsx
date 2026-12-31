/**
 * A tldraw canvas speaks the reader's language, not the browser's (#5924).
 *
 * tldraw takes its interface language from its own user preferences, which
 * default to the browser's language, and ships no Bulgarian: the phone audit
 * found "Menu" in English on the Bulgarian agent view. Mounted on a REAL
 * editor, the view must set tldraw's locale to the product's and render the
 * menu trigger in Bulgarian; an English reader keeps tldraw's English. The
 * translation itself is held to tldraw's own key list and to Bulgarian text.
 */
import { installTldrawJsdomShims } from '../helpers/tldraw-jsdom';

installTldrawJsdomShims();

let mockLocale = 'bg';
jest.mock('next-intl', () => ({
    useTranslations: () => (key: string) => key,
    useLocale: () => mockLocale,
}));

import path from 'node:path';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import type { Editor } from 'tldraw';

import { AgentCanvasView } from '@/components/processes/agent-view/AgentCanvasView';
import { TLDRAW_BG } from '@/components/processes/tldraw/translation-bg';
import { SHAPE_NAMES, tldrawLocaleFor } from '@/components/processes/tldraw/reader-language';
import { AGENT_FLOW_NODE_SHAPE_TYPE, AgentFlowNodeShapeUtil } from '@/components/processes/agent-flow/AgentFlowNodeShapeUtil';
import { AGENT_VIEW_NODE_SHAPE_TYPE } from '@/components/processes/agent-view/AgentViewNodeShapeUtil';
import { PROCESS_EDGE_SHAPE_TYPE } from '@/components/processes/tldraw/process-edge-shape';
import { PROCESS_NODE_SHAPE_TYPE } from '@/components/processes/tldraw/process-node-shape';
import type { AgentCanvasProjection } from '@/lib/agentic/agent-canvas-projection';

const PROJECTION: AgentCanvasProjection = {
    agent: { id: 'a1', name: 'Posture agent', status: 'ACTIVE', autonomyLevel: 2, riskTier: 'LOW', effectiveCeiling: 2 },
    envelope: { grants: [], policyCardVersion: null, breakerState: null, killScope: null },
    profile: { state: 'NONE' } as unknown as AgentCanvasProjection['profile'],
    workflows: [],
    usedIn: [],
};

async function mount(): Promise<Editor> {
    let editor: Editor | undefined;
    await act(async () => {
        render(
            <div style={{ width: 800, height: 600 }}>
                <AgentCanvasView projection={PROJECTION} onEditorReady={(e) => (editor = e)} />
            </div>,
        );
    });
    if (!editor) throw new Error('the view did not finish mounting');
    return editor;
}

afterEach(() => {
    cleanup();
    window.localStorage.clear();
});

describe('the agent canvas in the reader\'s language', () => {
    it('sets tldraw\'s locale to a Bulgarian reader\'s and labels its menu in Bulgarian', async () => {
        mockLocale = 'bg';
        const editor = await mount();
        await waitFor(() => expect(editor.user.getLocale()).toBe('bg'));
        await waitFor(() => expect(screen.getAllByTitle('Меню').length).toBeGreaterThan(0));
        expect(screen.queryByTitle('Menu')).toBeNull();
    });

    it('keeps tldraw\'s own English for an English reader', async () => {
        mockLocale = 'en';
        const editor = await mount();
        await waitFor(() => expect(editor.user.getLocale()).toBe('en'));
        await waitFor(() => expect(screen.getAllByTitle('Menu').length).toBeGreaterThan(0));
    });

    it.each([
        ['bg', 'Поле'],
        ['en', 'Box'],
    ])('tells a screen reader (%s) what the selected box says and is, never tldraw\'s key for it', async (locale, name) => {
        mockLocale = locale;
        const editor = await mount();
        await waitFor(() => expect(editor.user.getLocale()).toBe(locale));
        const box = editor.getCurrentPageShapes().find((s) => (s.props as { label?: string }).label === 'Posture agent')!;
        act(() => {
            editor.select(box.id);
        });
        const spoken = await waitFor(() => {
            const text = screen.getAllByRole('status').map((e) => e.textContent ?? '').find((t) => t.includes('Posture agent'));
            expect(text).toBeDefined();
            return text!;
        });
        expect(spoken).toContain(`, ${name}. `);
        expect(spoken).not.toContain('tool.');
    });

    it('opens on one box at its real size, not enlarged to fill the view', async () => {
        // jsdom lays nothing out, so every element has no size to fit to.
        const size = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 900, 700));
        const editor = await mount();
        expect(editor.getCurrentPageShapes()).toHaveLength(1);
        expect(editor.getZoomLevel()).toBe(1);
        size.mockRestore();
    });

    it('maps the product\'s locale to tldraw\'s code', () => {
        expect(tldrawLocaleFor('bg')).toBe('bg');
        expect(tldrawLocaleFor('en-GB')).toBe('en');
    });
});

describe('the names of the product\'s own shapes', () => {
    it('cover every shape a canvas here registers, in both languages', () => {
        const types = [PROCESS_NODE_SHAPE_TYPE, PROCESS_EDGE_SHAPE_TYPE, AGENT_FLOW_NODE_SHAPE_TYPE, AGENT_VIEW_NODE_SHAPE_TYPE];
        for (const names of Object.values(SHAPE_NAMES)) expect(Object.keys(names).sort()).toEqual(types.map((t) => `tool.${t}`).sort());
    });

    it('a flow step is announced with what is wrong with it', () => {
        const say = AgentFlowNodeShapeUtil.prototype.getAriaDescriptor;
        const props = { label: 'Read risks', detail: 'list_risks', problems: ['No tool is chosen'], replayNote: '' };
        expect(say.call(null as never, { props } as never)).toBe('Read risks, list_risks, No tool is chosen');
    });
});

describe('the Bulgarian tldraw translation', () => {
    it('names only keys tldraw has, and covers the menu the canvases show', () => {
        // The English tldraw renders when a key is missing: every key we
        // translate must be one of its, or the translation answers nothing.
        // Not in tldraw's public exports, so read beside its resolved entry point.
        const { DEFAULT_TRANSLATION } = require(
            path.join(path.dirname(require.resolve('tldraw')), 'lib/ui/hooks/useTranslation/defaultTranslation.js'),
        ) as { DEFAULT_TRANSLATION: Record<string, string> };
        const known = new Set(Object.keys(DEFAULT_TRANSLATION));
        expect(known.size).toBeGreaterThan(400);
        expect(Object.keys(TLDRAW_BG).filter((k) => !known.has(k))).toEqual([]);
        for (const key of ['menu.title', 'menu.edit', 'menu.view', 'menu.preferences', 'action.zoom-to-fit', 'action.zoom-in', 'action.zoom-out']) {
            expect(TLDRAW_BG).toHaveProperty([key]);
        }
    });

    it('is Bulgarian: every value is Cyrillic text, a file format, a percentage or a count', () => {
        const notBulgarian = Object.entries(TLDRAW_BG).filter(
            ([, v]) => !/[Ѐ-ӿ]/.test(v as string) && !/^(?:PNG|SVG|\d+%)$/.test(v as string),
        );
        expect(notBulgarian).toEqual([]);
    });
});
