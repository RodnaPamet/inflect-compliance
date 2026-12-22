'use client';

/**
 * The canvas editor: the one file of the module that loads tldraw (Islestone
 * module A29b; Islestone's `components/canvas/CanvasEditor.tsx`, sub-phases
 * 4.2a and 4.2b, same licensor; its ADR 0016, owner decisions 379 to 390).
 * Reached only through `next/dynamic` (`CanvasBody.tsx`;
 * `tests/guards/pm-canvas-editor-single-seam.test.ts`).
 *
 * Its store is bound to the canvas's collaboration document when it mounts
 * (`bindCanvas`): the person's own changes go to the document, everyone else's
 * come back, and it is read-only while the binding says so.
 *
 *   - One page and the whiteboard's tools (decision 388). No media, embed,
 *     bookmark or group, and no action that would make one.
 *   - Nothing asks another host. The handlers for files, embeds, SVG and
 *     Excalidraw content are removed; shapes copied from another tldraw canvas
 *     lose what this one does not hold before they are drawn (`paste.ts`); a
 *     pasted address becomes a text shape, linked when the canvas's link rule
 *     takes it. Fonts, icons and the message file are this app's own files
 *     (`public/vendor/tldraw/`), and the embeds' icons, which tldraw loads
 *     whether or not an embed can be made, are switched off.
 *   - Rich text is what the canvas schema holds: no headings or strike, lists
 *     three deep, links by the pages' rule.
 *   - Presence (decision 390): this person's pointer and selection, at most ten
 *     times a second; everybody else's drawn here only, never written.
 *   - `preview` (decision 391): no interface, read-only, the camera fitted.
 *   - The person's tldraw preferences live in memory: the language is the
 *     product's and the colour scheme its theme, so tldraw's menus for those
 *     two are not offered. Nothing goes to localStorage or IndexedDB.
 *   - The watermark is tldraw's, shown as tldraw shows it (its licence, the
 *     owner's instruction): nothing here names, covers, clips or restyles it,
 *     and nothing of the product's sits over the bottom-right corner. No
 *     licence key is passed.
 */
import 'tldraw/tldraw.css';

import type { HocuspocusProvider } from '@hocuspocus/provider';
import { useLocale } from 'next-intl';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    ArrowToolbarItem,
    atom,
    DEFAULT_EMBED_DEFINITIONS,
    defaultAddFontsFromNode,
    defaultHandleExternalTldrawContent,
    DefaultMainMenu,
    DefaultToolbar,
    DrawToolbarItem,
    EditSubmenu,
    type Editor,
    EllipseToolbarItem,
    EraserToolbarItem,
    ExportFileContentSubMenu,
    FrameToolbarItem,
    HandToolbarItem,
    InstancePresenceRecordType,
    KeyboardShiftEnterTweakExtension,
    KeyboardShortcutsMenuItem,
    LANGUAGES,
    LineToolbarItem,
    NoteToolbarItem,
    react,
    RectangleToolbarItem,
    SelectToolbarItem,
    TextToolbarItem,
    tipTapDefaultExtensions,
    type TLComponents,
    type TLInstancePresence,
    Tldraw,
    TldrawUiMenuGroup,
    TldrawUiMenuSubmenu,
    type TLTextOptions,
    type TLUiAssetUrlOverrides,
    type TLUiOverrides,
    type TLUiTranslationKey,
    type TLUserPreferences,
    ToggleDynamicSizeModeItem,
    ToggleEdgeScrollingItem,
    ToggleGridItem,
    ToggleKeyboardShortcutsItem,
    TogglePasteAtCursorItem,
    ToggleReduceMotionItem,
    ToggleSnapModeItem,
    ToggleToolLockItem,
    ToggleWrapModeItem,
    toRichText,
    useTldrawUser,
    ViewSubmenu,
} from 'tldraw';
import type * as Y from 'yjs';

import { TLDRAW_ASSET_URLS, TLDRAW_VENDORED_VERSION } from '@/components/processes/tldraw/asset-urls';
import { TLDRAW_TRANSLATIONS, tldrawLocaleFor } from '@/components/processes/tldraw/reader-language';
import { keepCanvasShapes } from '@/lib/pm/canvas/paste';
import { CANVAS_PRESENCE_SELECTED_MAX, canvasPeers } from '@/lib/pm/canvas/presence';
import { CANVAS_LIST_DEPTH, isAllowedCanvasUrl } from '@/lib/pm/canvas/schema';
import { bindCanvas, type CanvasBinding, type CanvasBindingStatus, type CanvasStoreLike } from '@/lib/pm/canvas/yjs-binding';
import { isAllowedPageUri } from '@/lib/pm/link-uri';

import { TLDRAW_ICONS } from './tldraw-icons';

/** Module scope: a new object each render would be a new editor option on every pass. */
const TLDRAW_OPTIONS = { maxPages: 1 } as const;
const NO_FILE_TYPES: readonly string[] = [];
/** The whiteboard's tools (decision 388), the two shapes on the toolbar by their own ids; the rest are deleted, shortcuts included. */
const KEPT_TOOLS = new Set(['select', 'hand', 'text', 'note', 'rectangle', 'ellipse', 'frame', 'arrow', 'draw', 'line', 'eraser']);
const REMOVED_ACTIONS = [
    // Would make a shape the canvas does not hold.
    'insert-media', 'insert-embed', 'convert-to-embed', 'convert-to-bookmark', 'flatten-to-image', 'image-replace', 'video-replace', 'group', 'ungroup',
    // One page; the theme is the product's; presence carries no chat.
    'move-to-new-page', 'toggle-dark-mode', 'toggle-debug-mode', 'open-cursor-chat',
];
const TLDRAW_OVERRIDES: TLUiOverrides = {
    translations: TLDRAW_TRANSLATIONS,
    tools(_editor, tools) {
        for (const id of Object.keys(tools)) {
            if (!KEPT_TOOLS.has(id)) delete tools[id];
        }
        return tools;
    },
    actions(_editor, actions) {
        for (const id of REMOVED_ACTIONS) delete actions[id];
        return actions;
    },
};

function CanvasToolbar() {
    return (
        <DefaultToolbar>
            <SelectToolbarItem />
            <HandToolbarItem />
            <TextToolbarItem />
            <NoteToolbarItem />
            <RectangleToolbarItem />
            <EllipseToolbarItem />
            <FrameToolbarItem />
            <ArrowToolbarItem />
            <DrawToolbarItem />
            <LineToolbarItem />
            <EraserToolbarItem />
        </DefaultToolbar>
    );
}

/** A key of tldraw's own messages, not a sentence. */
const PREFERENCES: TLUiTranslationKey = 'menu.preferences';

/** tldraw's own menu without its language and colour menus: both follow the product. */
function CanvasMainMenu() {
    return (
        <DefaultMainMenu>
            <TldrawUiMenuGroup id="basic">
                <EditSubmenu />
                <ViewSubmenu />
                <ExportFileContentSubMenu />
            </TldrawUiMenuGroup>
            <TldrawUiMenuGroup id="preferences">
                <TldrawUiMenuSubmenu id="preferences" label={PREFERENCES}>
                    <TldrawUiMenuGroup id="preferences-actions">
                        <ToggleSnapModeItem />
                        <ToggleToolLockItem />
                        <ToggleGridItem />
                        <ToggleWrapModeItem />
                        <ToggleEdgeScrollingItem />
                        <ToggleReduceMotionItem />
                        <ToggleKeyboardShortcutsItem />
                        <ToggleDynamicSizeModeItem />
                        <TogglePasteAtCursorItem />
                    </TldrawUiMenuGroup>
                </TldrawUiMenuSubmenu>
                <KeyboardShortcutsMenuItem />
            </TldrawUiMenuGroup>
        </DefaultMainMenu>
    );
}
const TLDRAW_COMPONENTS: TLComponents = { Toolbar: CanvasToolbar, MainMenu: CanvasMainMenu };

const VENDOR = `/vendor/tldraw/${TLDRAW_VENDORED_VERSION}`;
/**
 * Every file tldraw loads, from this app: the fonts the process canvas uses,
 * every icon as a fragment of one sprite, and one message file for every
 * locale (tldraw asks for it before it uses the English it carries; the
 * Bulgarian is `TLDRAW_TRANSLATIONS`). An empty address is not loaded.
 */
const ASSET_URLS: TLUiAssetUrlOverrides = {
    fonts: TLDRAW_ASSET_URLS.fonts,
    icons: Object.fromEntries(TLDRAW_ICONS.map((name) => [name, `${VENDOR}/icons/0_merged.svg#${name}`])),
    translations: Object.fromEntries(LANGUAGES.map(({ locale }) => [locale, `${VENDOR}/translations/en.json`])),
    embedIcons: Object.fromEntries(DEFAULT_EMBED_DEFINITIONS.map(({ type }) => [type, ''])),
};

/**
 * Lists nest at most `CANVAS_LIST_DEPTH` deep (decision 505): Tab in a list
 * item already that deep does nothing. An extension of tldraw's own Tiptap 2,
 * made from one it exports, so no second Tiptap is loaded; ahead of the list
 * item's own Tab.
 */
type TiptapLike = { state: { selection: { $from: { depth: number; node(depth: number): { type: { name: string } } } } } };
const LIST_DEPTH_GUARD = (KeyboardShiftEnterTweakExtension as unknown as { extend(config: Record<string, unknown>): unknown }).extend({
    name: 'canvasListDepth',
    priority: 1000,
    addKeyboardShortcuts(this: { editor: TiptapLike }) {
        return {
            Tab: () => {
                const { $from } = this.editor.state.selection;
                let lists = 0;
                for (let d = $from.depth; d > 0; d--) {
                    const name = $from.node(d).type.name;
                    if (name === 'bulletList' || name === 'orderedList') lists++;
                }
                return lists >= CANVAS_LIST_DEPTH;
            },
        };
    },
});

/** tldraw's Tiptap restricted to the canvas schema's rich text; Tiptap 2's `configure` merges these with tldraw's own options. */
type Configurable = { name: string; configure(options: Record<string, unknown>): unknown };
const TEXT_OPTIONS: TLTextOptions = {
    addFontsFromNode: defaultAddFontsFromNode,
    tipTapConfig: {
        extensions: tipTapDefaultExtensions
            .map((extension) => {
                const ext = extension as unknown as Configurable;
                if (ext.name === 'starterKit') return ext.configure({ heading: false, strike: false });
                if (ext.name === 'link') {
                    return ext.configure({ isAllowedUri: (url: string) => isAllowedPageUri(url), shouldAutoLink: (url: string) => isAllowedPageUri(url) });
                }
                return extension;
            })
            .concat(LIST_DEPTH_GUARD) as typeof tipTapDefaultExtensions,
    },
};

/** Take away every way pasted or dropped content could reach another host (`null` unregisters a handler: the content is ignored). */
function closeExternalContent(editor: Editor, onDropped: (count: number) => void): void {
    editor.registerExternalAssetHandler('url', null);
    editor.registerExternalAssetHandler('file', null);
    editor.registerExternalContentHandler('files', null);
    editor.registerExternalContentHandler('file-replace', null);
    editor.registerExternalContentHandler('embed', null);
    editor.registerExternalContentHandler('svg-text', null);
    editor.registerExternalContentHandler('excalidraw', null);
    editor.registerExternalContentHandler('tldraw', async (info) => {
        const { content, dropped } = keepCanvasShapes(info.content);
        if (content.shapes.length > 0) await defaultHandleExternalTldrawContent(editor, { point: info.point, content });
        onDropped(dropped);
    });
    editor.registerExternalContentHandler('url', async ({ point, url }) => {
        const at = point ?? editor.getViewportPageBounds().center;
        const text = url.slice(0, 2_000);
        const richText = isAllowedCanvasUrl(text)
            ? { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text, marks: [{ type: 'link', attrs: { href: text } }] }] }] }
            : toRichText(text);
        editor.createShape({ type: 'text', x: at.x, y: at.y, props: { richText: richText as ReturnType<typeof toRichText> } });
    });
}

/** Fit the content in view (the preview's camera); a container with no size yet is tried on the next frame. */
function fitToContent(editor: Editor): void {
    try {
        editor.zoomToFit({ force: true });
    } catch {
        // Nothing to fit to yet.
    }
}

/** This client's pointer and selection into the awareness, at most ten times a second (decision 390). */
function shareOwnPresence(editor: Editor, provider: HocuspocusProvider): () => void {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const send = () => {
        timer = null;
        const point = editor.inputs.currentPagePoint;
        provider.setAwarenessField('canvas', {
            cursor: Number.isFinite(point.x) && Number.isFinite(point.y) ? { x: point.x, y: point.y } : null,
            selected: editor.getSelectedShapeIds().slice(0, CANVAS_PRESENCE_SELECTED_MAX),
        });
    };
    const schedule = () => {
        timer ??= setTimeout(send, 100);
    };
    const onEvent = (info: { type: string }) => {
        if (info.type === 'pointer') schedule();
    };
    editor.on('event', onEvent);
    const stopSelection = react('canvas selection', () => {
        editor.getSelectedShapeIds();
        schedule();
    });
    return () => {
        editor.off('event', onEvent);
        stopSelection();
        if (timer) clearTimeout(timer);
        provider.setAwarenessField('canvas', null);
    };
}

/** Everyone else's pointer and selection as presence records on this client only (decision 390). */
function showPeers(editor: Editor, provider: HocuspocusProvider): () => void {
    const awareness = provider.awareness;
    if (!awareness) return () => undefined;
    const shown = new Set<TLInstancePresence['id']>();
    const lastCursor = new Map<number, { x: number; y: number }>();
    const read = () => {
        const next: TLInstancePresence[] = [];
        for (const peer of canvasPeers(awareness.getStates() as Map<number, Record<string, unknown>>, awareness.clientID)) {
            if (peer.canvas.cursor) lastCursor.set(peer.clientId, peer.canvas.cursor);
            const cursor = lastCursor.get(peer.clientId);
            if (!cursor) continue;
            next.push(
                InstancePresenceRecordType.create({
                    id: InstancePresenceRecordType.createId(`canvas-${peer.clientId}`),
                    userId: peer.user.id,
                    userName: peer.user.name,
                    color: peer.user.color,
                    currentPageId: editor.getCurrentPageId(),
                    cursor: { x: cursor.x, y: cursor.y, type: 'default', rotation: 0 },
                    selectedShapeIds: peer.canvas.selected as TLInstancePresence['selectedShapeIds'],
                    // An idle person's cursor fades as tldraw fades an inactive one.
                    lastActivityTimestamp: peer.idle ? 0 : Date.now(),
                }),
            );
        }
        const ids = new Set(next.map((r) => r.id));
        const gone = [...shown].filter((id) => !ids.has(id));
        editor.store.mergeRemoteChanges(() => {
            if (gone.length > 0) editor.store.remove(gone);
            if (next.length > 0) editor.store.put(next);
        });
        shown.clear();
        for (const id of ids) shown.add(id);
    };
    awareness.on('change', read);
    read();
    return () => {
        awareness.off('change', read);
        if (shown.size > 0) editor.store.mergeRemoteChanges(() => editor.store.remove([...shown]));
    };
}

export interface CanvasEditorProps {
    /** The product's theme; tldraw's colour scheme follows it. */
    theme: 'light' | 'dark';
    /** The canvas's collaboration document, already synced (`usePageCollaboration`). */
    doc: Y.Doc;
    /** Its provider: the awareness carries presence. */
    provider: HocuspocusProvider;
    /** The person, so tldraw leaves their own other tabs out of the collaborators. */
    userId: string;
    /** May the person change the canvas now (their access, the connection, the width)? */
    editable: boolean;
    /** `editor`: the full editor; `preview`: no interface, read-only, fitted to the content (decision 391). */
    variant: 'editor' | 'preview';
    onStatus: (status: CanvasBindingStatus) => void;
}

export default function CanvasEditor({ theme, doc, provider, userId, editable, variant, onStatus }: CanvasEditorProps) {
    const locale = tldrawLocaleFor(useLocale());
    // One atom and one setter for the editor's life: `useTldrawUser` memoises on
    // them, and a new user would mount the editor again and lose its undo history.
    const [preferences] = useState(() => atom<TLUserPreferences>('canvas user', { id: userId, locale, colorScheme: theme }));
    useEffect(() => {
        preferences.set({ ...preferences.get(), id: userId, locale, colorScheme: theme });
    }, [preferences, userId, locale, theme]);
    const setPreferences = useCallback((next: TLUserPreferences) => void preferences.set(next), [preferences]);
    const user = useTldrawUser({ userPreferences: preferences, setUserPreferences: setPreferences });
    const editorRef = useRef<Editor | null>(null);
    const bindingRef = useRef<CanvasBinding | null>(null);
    const latest = useRef({ editable, onStatus });
    useLayoutEffect(() => {
        latest.current = { editable, onStatus };
    });

    // The person's access changed: the binding and the editor follow it.
    useEffect(() => {
        bindingRef.current?.setEditable(editable);
        editorRef.current?.updateInstanceState({ isReadonly: bindingRef.current?.status().mode !== 'editing' });
    }, [editable]);

    const onMount = (editor: Editor) => {
        editorRef.current = editor;
        closeExternalContent(editor, (count) => bindingRef.current?.noteRefused(count));
        const binding = bindCanvas({
            doc,
            store: editor.store as unknown as CanvasStoreLike,
            editable: latest.current.editable,
            onStatus: (status) => {
                editor.updateInstanceState({ isReadonly: status.mode !== 'editing' });
                latest.current.onStatus(status);
            },
        });
        bindingRef.current = binding;
        const stopOwn = variant === 'editor' ? shareOwnPresence(editor, provider) : () => undefined;
        const stopPeers = showPeers(editor, provider);
        if (variant === 'preview') {
            fitToContent(editor);
            window.requestAnimationFrame(() => fitToContent(editor));
        } else {
            // The editor opens where the drawing is, at most at its own size: the camera is nobody's to keep, and a drawing may lie anywhere.
            const drawn = editor.getCurrentPageBounds();
            const sized = editor.getViewportScreenBounds().w > 1;
            if (drawn && sized) editor.zoomToBounds(drawn, { targetZoom: 1, force: true });
        }
        return () => {
            stopOwn();
            stopPeers();
            binding.destroy();
            bindingRef.current = null;
            editorRef.current = null;
        };
    };

    return (
        <div className="h-full w-full" data-variant={variant}>
            <Tldraw
                user={user}
                options={TLDRAW_OPTIONS}
                overrides={TLDRAW_OVERRIDES}
                components={TLDRAW_COMPONENTS}
                assetUrls={ASSET_URLS}
                textOptions={TEXT_OPTIONS}
                acceptedImageMimeTypes={NO_FILE_TYPES}
                acceptedVideoMimeTypes={NO_FILE_TYPES}
                hideUi={variant === 'preview'}
                onMount={onMount}
            />
        </div>
    );
}
