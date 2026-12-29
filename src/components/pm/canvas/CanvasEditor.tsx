'use client';

/**
 * The canvas editor: the one file of the module that loads tldraw (Islestone
 * module A29b; Islestone's `components/canvas/CanvasEditor.tsx`, sub-phases
 * 4.2a and 4.2b, same licensor; its ADR 0016, owner decisions 379 to 390).
 * Reached only through `next/dynamic` (`CanvasFrame.tsx`;
 * `tests/guards/pm-canvas-editor-single-seam.test.ts`).
 *
 * Its store is bound to the canvas's collaboration document when it mounts
 * (`bindCanvas`): the person's own changes go to the document, everyone else's
 * come back, and it is read-only while the binding says so.
 *
 *   - One page and the whiteboard's tools (decision 388). No video, embed,
 *     bookmark or group, and no action that would make one.
 *   - Images (A32h, Islestone's 4.4c, decision 457), where the server says the
 *     person may attach to the canvas: chosen, dropped, pasted, or put in
 *     another's place. Each is uploaded as a file of the canvas and its shape is
 *     placed once the malware check let it through and its preview copy is made.
 *     The document holds the file's id; every reader's browser draws the preview
 *     copy from the page's own route. tldraw reads no image file here.
 *   - Nothing asks another host. The handlers for embeds, SVG and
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
 *   - A work item shape (A30a, Islestone's 4.2c, decision 392) holds an item's
 *     id and a size and nothing else: its card (`CanvasItems.tsx`), its name to
 *     a screen reader and its picture in an export are the item as this reader
 *     may see it now. The bar above the canvas adds items, makes them from
 *     shapes and makes a connector a dependency; a pasted key or item address
 *     becomes a shape too.
 *   - "Tidy up" and "Export" (A30c, decisions 381 and 384) stand beside it. A
 *     drawing leaves the app only through that export, which is recorded, so
 *     tldraw's own exports, its copies as an image and its print are removed.
 *   - A canvas has a kind (A34d, Islestone's 4.6, decision 401): a whiteboard has
 *     the tools above; an electrical design has select, hand, text, frame and the
 *     eraser. Every shape and binding is registered whatever the kind, so a stored
 *     canvas is always drawn: an electrical design's are
 *     `electrical/electrical-tldraw.tsx`, built here on tldraw's runtime. Where
 *     the workspace offers them, its symbols, values, checks and tables stand
 *     beside the canvas (A34e, `electrical/ElectricalDesign.tsx`), and every
 *     image placed on one is its underlay: under everything, and locked (A34i,
 *     decision 414).
 *   - `preview` (decision 391): no interface, read-only, the camera fitted. A
 *     version (A30b, Islestone's 4.2d, decision 395) is one over its records with
 *     no provider, and a compare draws an outline round each shape the newer
 *     version added, moved or changed (`overlay`).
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
import { useLocale, useTranslations } from 'next-intl';
import dynamic from 'next/dynamic';
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    ArrangeMenuSubmenu,
    ArrowToolbarItem,
    AssetRecordType,
    AssetToolbarItem,
    atom,
    BaseBoxShapeUtil,
    BindingUtil,
    ClipboardMenuGroup,
    createBindingId,
    createShapeId,
    DEFAULT_EMBED_DEFINITIONS,
    defaultAddFontsFromNode,
    defaultHandleExternalTextContent,
    defaultHandleExternalTldrawContent,
    DefaultContextMenu,
    DefaultMainMenu,
    DefaultToolbar,
    DrawToolbarItem,
    EditMenuSubmenu,
    type Editor,
    EllipseToolbarItem,
    EraserToolbarItem,
    FrameToolbarItem,
    getDefaultColorTheme,
    HandToolbarItem,
    HTMLContainer,
    InstancePresenceRecordType,
    KeyboardShiftEnterTweakExtension,
    KeyboardShortcutsMenuItem,
    LANGUAGES,
    LineToolbarItem,
    MiscMenuGroup,
    NoteToolbarItem,
    Polyline2d,
    react,
    Rectangle2d,
    RectangleToolbarItem,
    ReorderMenuSubmenu,
    SelectAllMenuItem,
    SelectToolbarItem,
    ShapeUtil,
    StateNode,
    SVGContainer,
    type SvgExportContext,
    TextToolbarItem,
    tipTapDefaultExtensions,
    type TLAssetId,
    type TLAssetStore,
    type TLBaseShape,
    type TLBindingUpdate,
    type TLComponents,
    type TLInstancePresence,
    Tldraw,
    TldrawUiMenuGroup,
    TldrawUiMenuSubmenu,
    type TLImageShape,
    type TLShape,
    type TLShapeId,
    type TLShapePartial,
    type TLTextOptions,
    type TLUiAssetUrlOverrides,
    type TLUiContextMenuProps,
    type TLUiOverrides,
    type TLUiTranslationKey,
    type TLUserPreferences,
    ToggleDynamicSizeModeItem,
    ToggleEdgeScrollingItem,
    ToggleGridItem,
    ToggleKeyboardShortcutsItem,
    ToggleLockMenuItem,
    TogglePasteAtCursorItem,
    ToggleReduceMotionItem,
    ToggleSnapModeItem,
    ToggleToolLockItem,
    ToggleWrapModeItem,
    toRichText,
    UndoRedoGroup,
    UnlockAllMenuItem,
    useEditor,
    useTldrawUser,
    useValue,
    Vec,
    type VecLike,
    ViewSubmenu,
} from 'tldraw';
import type * as Y from 'yjs';

import { TLDRAW_ASSET_URLS, TLDRAW_VENDORED_VERSION } from '@/components/processes/tldraw/asset-urls';
import { TLDRAW_TRANSLATIONS, tldrawLocaleFor } from '@/components/processes/tldraw/reader-language';
import { waitForPageImage } from '@/components/pm/pages/attachments/use-page-attachments';
import { useTimelineWrites } from '@/components/pm/work-items/data/use-timeline-writes';
import { refusalOf, uploadPageImage } from '@/components/pm/work-items/data/use-uploads';
import { WorkConfigProvider } from '@/components/pm/work-items/data/use-work-config';
import { useToast } from '@/components/ui/hooks';
import type { DiffClass } from '@/lib/pm/canvas/diff';
import type { ExportEditorLike } from '@/lib/pm/canvas/export';
import type { CanvasDrawingExport } from '@/lib/pm/canvas/export-record';
import type { CanvasKind } from '@/lib/pm/canvas/kind';
import { isPlaced } from '@/lib/pm/canvas/lines';
import { keepCanvasShapes } from '@/lib/pm/canvas/paste';
import { CANVAS_PRESENCE_SELECTED_MAX, canvasPeers } from '@/lib/pm/canvas/presence';
import {
    CANVAS_LIMITS,
    CANVAS_LIST_DEPTH,
    CANVAS_STORE_SRC_PREFIX,
    canvasAttachmentIdOf,
    canvasRecordForDoc,
    isAllowedCanvasUrl,
    richTextPlainText,
    WORK_ITEM_SHAPE_PROPS,
    WORK_ITEM_SHAPE_SIZE,
    WORK_ITEM_SHAPE_TYPE,
    type CanvasRichText,
    type WorkItemShapeProps,
} from '@/lib/pm/canvas/schema';
import type { TidyDirection, TidyEditorLike } from '@/lib/pm/canvas/tidy-up';
import {
    connectorItems,
    gridPlacement,
    isConvertibleShapeType,
    itemShapeRoom,
    pastedItem,
    planConversion,
    proposedTitle,
    type CanvasCreatedItem,
    type CanvasItemRow,
    type CanvasPageItems,
    type ConvertibleBinding,
    type ConvertibleShape,
    type PastedItem,
} from '@/lib/pm/canvas/work-items';
import { bindCanvas, type CanvasBinding, type CanvasBindingStatus, type CanvasStoreLike } from '@/lib/pm/canvas/yjs-binding';
import { ApiClientError } from '@/lib/pm/data/api-client';
import { CORE_PITCH } from '@/lib/pm/electrical/multi-line';
import { ELECTRICAL_SHAPE_TYPE, type ElectricalShapeProps } from '@/lib/pm/electrical/spec';
import { fileReadPath, IMAGE_CONTENT_TYPES, pageFilesPath } from '@/lib/pm/files/attachments';
import { isAllowedPageUri } from '@/lib/pm/link-uri';
import { useTenantApiUrl, useTenantContext } from '@/lib/tenant-context-provider';

import { AddWorkItemDialog } from './AddWorkItemDialog';
import { CanvasItemsBar, CanvasItemsProvider, NO_CANVAS_SELECTION, useCanvasItemRefs, WorkItemCard, type CanvasItemsSelection } from './CanvasItems';
import { CanvasTools } from './CanvasTools';
import { CreateWorkItemsDialog } from './CreateWorkItemsDialog';
import { createElectricalOverlay, ElectricalMarksContext, MEASURE_LISTENERS, type ElectricalMarks } from './electrical/electrical-overlay';
import { createElectricalTldraw, type ElectricalWords } from './electrical/electrical-tldraw';
import { useElectricalWords } from './electrical/use-electrical-words';
import { TLDRAW_ICONS } from './tldraw-icons';
import { useCanvasItems } from './use-canvas-items';

/** The timeline's own question, loaded when it is asked. */
const AddDependencyDialog = dynamic(() => import('@/components/pm/work-items/timeline/AddDependencyDialog').then((m) => m.AddDependencyDialog), { ssr: false });

/** An electrical design's panel, loaded only beside one. */
const ElectricalDesign = dynamic(() => import('./electrical/ElectricalDesign'), { ssr: false });
const ELECTRICAL_RUNTIME = { react, createShapeId, createBindingId };

/**
 * Module scope: a new object each render would be a new editor option on every pass.
 * A click takes the topmost line within `hitTestMargin` pixels (8 unless said). The cores of
 * one cable stand `CORE_PITCH` apart, so within 8 a click on one core took the one beside it.
 */
const TLDRAW_OPTIONS: Record<CanvasKind, { readonly maxPages: number; readonly hitTestMargin?: number }> = {
    whiteboard: { maxPages: 1 },
    electricalDesign: { maxPages: 1, hitTestMargin: (CORE_PITCH * 2) / 3 },
};
const NO_FILE_TYPES: readonly string[] = [];
const IMAGE_FILE_TYPES: readonly string[] = IMAGE_CONTENT_TYPES;
/** A placed image is at most this long on its long side, in canvas units; it keeps its proportions. */
const IMAGE_PLACED_MAX = 800;
/** Whether the canvas takes images from this person now, for the toolbar tldraw draws (its components are fixed at the mount). */
const TakesImages = createContext(false);
/** Each kind's tools (decisions 388 and 401), a whiteboard's two shapes on the toolbar by their own ids, and images ('asset', offered only where they are taken); the rest are deleted, shortcuts included. */
const KEPT_TOOLS: Record<CanvasKind, ReadonlySet<string>> = {
    whiteboard: new Set(['select', 'hand', 'text', 'note', 'rectangle', 'ellipse', 'frame', 'arrow', 'draw', 'line', 'eraser', 'asset']),
    electricalDesign: new Set(['select', 'hand', 'text', 'frame', 'eraser']),
};
const REMOVED_ACTIONS = [
    // Would make a shape the canvas does not hold.
    'insert-media', 'insert-embed', 'convert-to-embed', 'convert-to-bookmark', 'flatten-to-image', 'video-replace', 'group', 'ungroup',
    // One page; the theme is the product's; presence carries no chat.
    'move-to-new-page', 'toggle-dark-mode', 'toggle-debug-mode', 'open-cursor-chat',
    // Would take the drawing out of the app unrecorded: "Export" is the way (A30c).
    'export-as-svg', 'export-as-png', 'export-all-as-svg', 'export-all-as-png', 'copy-as-svg', 'copy-as-png', 'print',
];
const overridesFor = (kind: CanvasKind): TLUiOverrides => ({
    translations: TLDRAW_TRANSLATIONS,
    tools(_editor, tools) {
        for (const id of Object.keys(tools)) {
            if (!KEPT_TOOLS[kind].has(id)) delete tools[id];
        }
        // Its shortcut belongs to the action taken away below, so its tooltip names none.
        if (tools.asset) tools.asset = { ...tools.asset, kbd: undefined };
        return tools;
    },
    actions(_editor, actions) {
        for (const id of REMOVED_ACTIONS) delete actions[id];
        return actions;
    },
});
/** Module scope, for the reason `TLDRAW_OPTIONS` is. */
const TLDRAW_OVERRIDES: Record<CanvasKind, TLUiOverrides> = { whiteboard: overridesFor('whiteboard'), electricalDesign: overridesFor('electricalDesign') };

/** The canvas's kind, for the toolbar (tldraw's components are fixed at the mount). */
const KindOfCanvas = createContext<CanvasKind>('whiteboard');

function CanvasToolbar() {
    const takesImages = useContext(TakesImages);
    if (useContext(KindOfCanvas) === 'electricalDesign') {
        return (
            <DefaultToolbar>
                <SelectToolbarItem />
                <HandToolbarItem />
                <TextToolbarItem />
                <FrameToolbarItem />
                <EraserToolbarItem />
            </DefaultToolbar>
        );
    }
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
            {takesImages && <AssetToolbarItem />}
            <EraserToolbarItem />
        </DefaultToolbar>
    );
}

/** Keys of tldraw's own messages, not sentences. */
const EDIT: TLUiTranslationKey = 'menu.edit';
const PREFERENCES: TLUiTranslationKey = 'menu.preferences';

/** tldraw's own menu without its language and colour menus (both follow the product) and its exports ("Export" above the canvas is the recorded one). */
function CanvasMainMenu() {
    return (
        <DefaultMainMenu>
            <TldrawUiMenuGroup id="basic">
                <TldrawUiMenuSubmenu id="edit" label={EDIT}>
                    <UndoRedoGroup />
                    <ClipboardMenuGroup />
                    <MiscMenuGroup />
                    <TldrawUiMenuGroup id="lock">
                        <ToggleLockMenuItem />
                        <UnlockAllMenuItem />
                    </TldrawUiMenuGroup>
                    <TldrawUiMenuGroup id="select-all">
                        <SelectAllMenuItem />
                    </TldrawUiMenuGroup>
                </TldrawUiMenuSubmenu>
                <ViewSubmenu />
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

/** tldraw's own context menu without its exports: like it, empty (so not shown) unless the select tool is held. */
function CanvasContextMenu(props: TLUiContextMenuProps) {
    const editor = useEditor();
    const selecting = useValue('canvas select tool', () => editor.getCurrentToolId() === 'select', [editor]);
    return (
        <DefaultContextMenu {...props}>
            {selecting && <CanvasContextMenuContent />}
        </DefaultContextMenu>
    );
}
function CanvasContextMenuContent() {
    return (
        <>
            <TldrawUiMenuGroup id="modify">
                <EditMenuSubmenu />
                <ArrangeMenuSubmenu />
                <ReorderMenuSubmenu />
            </TldrawUiMenuGroup>
            <ClipboardMenuGroup />
            <TldrawUiMenuGroup id="select-all">
                <SelectAllMenuItem />
            </TldrawUiMenuGroup>
        </>
    );
}

/** A compare's classes by shape id, for the outlines tldraw draws among the shapes (its components are fixed at the mount). */
const DiffOverlay = createContext<ReadonlyMap<string, DiffClass> | null>(null);
const DIFF_STROKE: Partial<Record<DiffClass, string>> = { added: 'var(--content-success)', moved: 'var(--content-info)', modified: 'var(--content-warning)' };
/** Space between a shape and its outline, in canvas units. */
const DIFF_GAP = 6;
function DiffOutlines() {
    const overlay = useContext(DiffOverlay);
    const editor = useEditor();
    const outlines = useValue(
        'canvas diff outlines',
        () =>
            [...(overlay ?? [])].flatMap(([id, cls]) => {
                const stroke = DIFF_STROKE[cls];
                const box = stroke && editor.getShapePageBounds(id as TLShapeId);
                return box ? [{ id, cls, stroke, x: box.x - DIFF_GAP, y: box.y - DIFF_GAP, width: box.w + 2 * DIFF_GAP, height: box.h + 2 * DIFF_GAP }] : [];
            }),
        [editor, overlay],
    );
    if (outlines.length === 0) return null;
    return (
        <svg aria-hidden="true" style={{ position: 'absolute', left: 0, top: 0, overflow: 'visible', pointerEvents: 'none' }}>
            {outlines.map(({ id, cls, ...box }) => (
                <rect key={id} {...box} rx={8} fill="none" strokeWidth={3} data-diff={cls} />
            ))}
        </svg>
    );
}
const ElectricalOverlay = createElectricalOverlay({ useEditor, useValue });
function CanvasOverlays() {
    return (
        <>
            <DiffOutlines />
            <ElectricalOverlay />
        </>
    );
}
const TLDRAW_COMPONENTS: TLComponents = { Toolbar: CanvasToolbar, MainMenu: CanvasMainMenu, ContextMenu: CanvasContextMenu, OnTheCanvas: CanvasOverlays };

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

/** What this reader may read of the canvas's items, for the words a shape has outside its card. */
interface ItemNames {
    of(workItemId: string): { key: string; title: string } | null;
    noAccess: string;
}
/** By editor: a version's preview beside a live canvas has its own reader's answers. */
const ITEM_NAMES = new WeakMap<Editor, { current: ItemNames }>();

/** A line of an exported card: tldraw draws no text for a shape of ours, and SVG wraps none. */
const EXPORT_TITLE_MAX = 34;
const exportLine = (text: string) => (Array.from(text).length > EXPORT_TITLE_MAX ? `${Array.from(text).slice(0, EXPORT_TITLE_MAX - 1).join('')}…` : text);

/**
 * The work item shape (decision 392): a box that holds an item's id and its
 * size. Its props are the canvas schema's own, so what tldraw accepts is what
 * the server keeps; it has no text of its own and is never edited in place.
 */
type WorkItemShape = TLBaseShape<typeof WORK_ITEM_SHAPE_TYPE, WorkItemShapeProps>;
class WorkItemShapeUtil extends BaseBoxShapeUtil<WorkItemShape> {
    static override type = WORK_ITEM_SHAPE_TYPE;
    static override props = WORK_ITEM_SHAPE_PROPS;
    override canEdit() {
        return false;
    }
    override getDefaultProps(): WorkItemShapeProps {
        return { workItemId: '', w: WORK_ITEM_SHAPE_SIZE.w, h: WORK_ITEM_SHAPE_SIZE.h };
    }
    /** What a screen reader hears when the shape is selected. */
    override getAriaDescriptor(shape: WorkItemShape) {
        const names = ITEM_NAMES.get(this.editor)?.current;
        const item = names?.of(shape.props.workItemId);
        return item ? `${item.key} ${item.title}` : names?.noAccess;
    }
    override component(shape: WorkItemShape) {
        return (
            <HTMLContainer style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}>
                <WorkItemCard workItemId={shape.props.workItemId} />
            </HTMLContainer>
        );
    }
    override indicator(shape: WorkItemShape) {
        return <rect width={shape.props.w} height={shape.props.h} rx={6} ry={6} />;
    }
    /** The card in an exported picture: the key and the title, or "No access". Its HTML needs the page around it, which an export has not. */
    override toSvg(shape: WorkItemShape, { isDarkMode }: SvgExportContext) {
        const colors = getDefaultColorTheme({ isDarkMode });
        const names = ITEM_NAMES.get(this.editor)?.current;
        const item = names?.of(shape.props.workItemId);
        const lines = item ? [item.key, exportLine(item.title)] : [names?.noAccess ?? ''];
        return (
            <g>
                <rect width={shape.props.w} height={shape.props.h} rx={6} ry={6} fill={colors.background} stroke={colors.grey.solid} strokeWidth={1} />
                {lines.map((line, i) => (
                    <text key={i} x={10} y={22 + i * 20} fontSize={12} fontFamily="sans-serif" fontWeight={item && i === 0 ? 600 : 400} fill={colors.text}>
                        {line}
                    </text>
                ))}
            </g>
        );
    }
}

/** The words an electrical design's shapes draw and say, by editor. */
const ELECTRICAL_WORDS = new WeakMap<Editor, { current: ElectricalWords }>();
/** An electrical design's shapes, its terminal binding and its two tools (A34d), on tldraw's runtime. */
const ELECTRICAL = createElectricalTldraw(
    { ShapeUtil, BindingUtil, StateNode, Rectangle2d, Polyline2d, SVGContainer, Vec, createShapeId, createBindingId, getDefaultColorTheme },
    { words: (editor) => ELECTRICAL_WORDS.get(editor)?.current, onMeasure: (editor, line, done) => MEASURE_LISTENERS.get(editor)?.(line, done) },
);
const SHAPE_UTILS = [WorkItemShapeUtil, ...ELECTRICAL.shapeUtils];
const BINDING_UTILS = ELECTRICAL.bindingUtils;
const TOOLS = ELECTRICAL.tools;

const isSymbol = (shape: TLShape) => (shape.type as string) === ELECTRICAL_SHAPE_TYPE;
const linkOf = (shape: TLShape) => (shape.props as { workItemId?: string }).workItemId;
/** The work items the canvas holds, each its shape or a symbol linked to one (decision 409): one cap for both. */
const heldItemsOf = (editor: Editor): string[] => editor.getCurrentPageShapes().flatMap((s) => ((s.type as string) === WORK_ITEM_SHAPE_TYPE || isSymbol(s) ? (linkOf(s) ?? []) : []));
/** What "Create work items" makes an item from: a shape with words of its own, or a symbol linked to none (A34f). */
const makesItem = (s: TLShape) => isConvertibleShapeType(s.type) || (isSymbol(s) && !linkOf(s));

/** The words "Create work items" reads from a sticky, a text or a drawn shape, or proposes for a symbol. */
function shapeWords(editor: Editor, shape: TLShape): string {
    if (isSymbol(shape)) return ELECTRICAL_WORDS.get(editor)?.current.itemTitle(shape.props as unknown as ElectricalShapeProps) ?? '';
    const { richText } = shape.props as { richText?: CanvasRichText };
    return richText ? richTextPlainText(richText) : '';
}

/** What the bar offers for what is selected now. */
function readSelection(editor: Editor): CanvasItemsSelection {
    const selected = editor.getSelectedShapes();
    const only = selected.length === 1 ? selected[0]! : null;
    let connector: CanvasItemsSelection['connector'] = null;
    if (only?.type === 'arrow') {
        const ends = editor.getBindingsFromShape(only, 'arrow') as unknown as ConvertibleBinding[];
        const targets = new Map(ends.flatMap((b) => {
            const target = editor.getShape(b.toId as TLShapeId);
            return target ? [[b.toId, { type: target.type as string, props: target.props as Record<string, unknown> }] as const] : [];
        }));
        connector = connectorItems(only.id, ends, targets);
    }
    return {
        convertible: selected
            .filter(makesItem)
            .map((s) => ({ shapeId: s.id as string, title: proposedTitle(shapeWords(editor, s)) }))
            .filter((s) => s.title !== ''),
        connector,
        itemId: only && (only.type as string) === WORK_ITEM_SHAPE_TYPE ? (only as unknown as WorkItemShape).props.workItemId : null,
        count: { all: selected.length, movable: selected.filter(isPlaced).length },
    };
}

/** Takes a pasted or dropped text that names a work item; answers false when it names none. */
type TakeItem = (text: string, point: VecLike | undefined) => boolean;

/** Takes image files, around a point or in the place of an image that is there. */
type TakeImages = (files: readonly File[], at: { point?: VecLike; replace?: TLShapeId }) => void;

/** Take away every way pasted or dropped content could reach another host (`null` unregisters a handler: the content is ignored). */
function closeExternalContent(editor: Editor, kind: CanvasKind, onDropped: (count: number) => void, takeItem: TakeItem, takeImages: TakeImages): void {
    editor.registerExternalAssetHandler('url', null);
    editor.registerExternalAssetHandler('file', null);
    editor.registerExternalContentHandler('files', async ({ files, point }) => takeImages(files, { point }));
    editor.registerExternalContentHandler('file-replace', async ({ file, shapeId }) => takeImages([file], { replace: shapeId }));
    editor.registerExternalContentHandler('embed', null);
    editor.registerExternalContentHandler('svg-text', null);
    editor.registerExternalContentHandler('excalidraw', null);
    editor.registerExternalContentHandler('tldraw', async (info) => {
        const { content, dropped } = keepCanvasShapes(info.content, kind, (id) => editor.getAsset(id as TLAssetId) !== undefined);
        if (content.shapes.length > 0) await defaultHandleExternalTldrawContent(editor, { point: info.point, content });
        onDropped(dropped);
    });
    editor.registerExternalContentHandler('text', async (info) => {
        if (!takeItem(info.text, info.point)) await defaultHandleExternalTextContent(editor, info);
    });
    editor.registerExternalContentHandler('url', async ({ point, url }) => {
        if (takeItem(url, point)) return;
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
    pageId: string;
    /** What the canvas holds (decision 401); it never changes. */
    kind: CanvasKind;
    /** The product's theme; tldraw's colour scheme follows it. */
    theme: 'light' | 'dark';
    /** The canvas's collaboration document, already synced (`usePageCollaboration`). */
    doc: Y.Doc;
    /** Its provider: the awareness carries presence. Null for a version's records, which nobody shares. */
    provider: HocuspocusProvider | null;
    /** The person, so tldraw leaves their own other tabs out of the collaborators. */
    userId: string;
    /** May the person change the canvas now (their access, the connection, the width)? */
    editable: boolean;
    /** `editor`: the full editor; `preview`: no interface, read-only, fitted to the content (decision 391). */
    variant: 'editor' | 'preview';
    /** The server says this person may attach to the canvas (A32h): it takes images while it is editable. */
    takesImages?: boolean;
    /** What the canvas offers above it; without it the cards are drawn and nothing is offered. */
    items?: CanvasPageItems;
    /** A `preview` that can be taken along as a picture: the only drawing there is while the module may only be read. */
    exportable?: boolean;
    /** A compare: what the newer version did to each shape, outlined on it. */
    overlay?: ReadonlyMap<string, DiffClass>;
    onStatus: (status: CanvasBindingStatus) => void;
}

type ItemsDialog = { kind: 'add' } | { kind: 'create'; shapes: readonly CanvasItemRow[] } | { kind: 'dependency'; fromItemId: string; toItemId: string };

export default function CanvasEditor(props: CanvasEditorProps) {
    const [itemIds, setItemIds] = useState<string[]>([]);
    const editor = (
        <CanvasItemsProvider ids={itemIds}>
            <KindOfCanvas.Provider value={props.kind}>
                <DiffOverlay.Provider value={props.overlay ?? null}>
                    <CanvasSurface {...props} onItemIds={setItemIds} />
                </DiffOverlay.Provider>
            </KindOfCanvas.Provider>
        </CanvasItemsProvider>
    );
    const create = props.items?.create;
    return create ? (
        <WorkConfigProvider config={create.config} affordances={create.affordances}>
            {editor}
        </WorkConfigProvider>
    ) : (
        editor
    );
}

function CanvasSurface({ pageId, kind, theme, doc, provider, userId, editable, variant, takesImages = false, items, exportable = false, onStatus, onItemIds }: CanvasEditorProps & { onItemIds: (ids: string[]) => void }) {
    const t = useTranslations('modules.pm.pages');
    const toast = useToast();
    const { tenantSlug } = useTenantContext();
    const apiUrl = useTenantApiUrl();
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
    const [mode, setMode] = useState<CanvasBindingStatus['mode'] | null>(null);
    const [selection, setSelection] = useState(NO_CANVAS_SELECTION);
    const [itemShapes, setItemShapes] = useState(0);
    const [dialog, setDialog] = useState<ItemsDialog | null>(null);
    const refs = useCanvasItemRefs();
    const { resolve, recordExport } = useCanvasItems(pageId);
    const { addDependency } = useTimelineWrites();
    const names = useRef<ItemNames>({ of: () => null, noAccess: '' });
    const electricalWords = useElectricalWords();
    /** The editor an electrical design's panel stands beside, and what the panel draws over it. */
    const [designed, setDesigned] = useState<Editor | null>(null);
    const [marks, setMarks] = useState<ElectricalMarks | null>(null);

    /** Item shapes for `ids` around a point (the middle of the view), selected; false when the canvas takes none now. */
    const placeItems = (ids: readonly string[], point?: VecLike): boolean => {
        const editor = editorRef.current;
        if (!editor || bindingRef.current?.status().mode !== 'editing') return false;
        if (itemShapeRoom(heldItemsOf(editor).length) < ids.length) {
            toast.error(t('canvas.items.full', { limit: CANVAS_LIMITS.workItemShapes }));
            return false;
        }
        const spots = gridPlacement(point ?? editor.getViewportPageBounds().center, ids.length);
        const shapes = ids.map((workItemId, i) => ({ id: createShapeId(), type: WORK_ITEM_SHAPE_TYPE, ...spots[i]!, props: { workItemId, ...WORK_ITEM_SHAPE_SIZE } }));
        editor.run(() => {
            editor.createShapes(shapes as unknown as TLShapePartial[]);
            editor.select(...shapes.map((s) => s.id));
        });
        return true;
    };

    /** A pasted or dropped key or item address: a shape where it was dropped, else at the pointer, when the person may see the item. */
    const placePasted = async (named: PastedItem, point: VecLike | undefined): Promise<void> => {
        const id = await resolve(named);
        if (!id) {
            toast.error(named.kind === 'key' ? t('canvas.items.unknownKey', { key: named.key }) : t('canvas.items.unknownAddress'));
            return;
        }
        const pointer = editorRef.current?.inputs.currentPagePoint;
        placeItems([id], point ?? (pointer ? { x: pointer.x, y: pointer.y } : undefined));
    };

    // An image's asset names a file of this canvas; its picture is the preview copy, from the page's own route.
    const pictureOf = (attachmentId: string) => apiUrl(fileReadPath(attachmentId, 'preview', pageFilesPath(pageId)));
    const pictures = useRef(pictureOf);
    // One store for the editor's life: a new one would mount the editor again, as a new user would.
    const [assetStore] = useState<TLAssetStore>(() => ({
        // Files reach the canvas through `placeImages`, never through tldraw's own upload.
        upload: () => Promise.reject(new Error('Images are uploaded through the page')),
        resolve(asset) {
            const id = canvasAttachmentIdOf(canvasRecordForDoc(asset).props.src);
            return id === null ? null : pictures.current(id);
        },
    }));
    // An electrical design takes them as its underlay (A34i, decision 414), where its tools are offered.
    const placing = variant === 'editor' && takesImages && mode === 'editing' && (kind === 'whiteboard' || items?.electrical === true);

    /** Upload each image as a file of the canvas, wait until it can be drawn, then place its shape, or put it in the place of another. */
    const placeImages = async (files: readonly File[], { point, replace }: Parameters<TakeImages>[1]): Promise<void> => {
        const editor = editorRef.current;
        const images = files.filter((f) => IMAGE_FILE_TYPES.includes(f.type));
        if (images.length < files.length) toast.error(t('canvas.images.typeRefused'));
        if (!editor || images.length === 0) return;
        toast.info(t('canvas.images.uploading', { count: images.length }));
        let offset = 0;
        for (const file of images) {
            try {
                const attachmentId = await uploadPageImage(apiUrl, pageId, file);
                const waited = await waitForPageImage(apiUrl, pageId, attachmentId);
                if (waited.state !== 'ready') {
                    toast.error(t(waited.state === 'held' ? 'canvas.images.held' : waited.state === 'missing' ? 'canvas.images.typeRefused' : 'canvas.images.notReady'));
                    continue;
                }
                // The canvas may have been closed, or become read-only, while the file was checked.
                if (editorRef.current !== editor || bindingRef.current?.status().mode !== 'editing') continue;
                const width = waited.image.imageWidth ?? IMAGE_PLACED_MAX;
                const height = waited.image.imageHeight ?? IMAGE_PLACED_MAX;
                const fit = Math.min(1, IMAGE_PLACED_MAX / Math.max(width, height));
                const assetId = AssetRecordType.createId();
                const size = { w: Math.max(1, Math.round(width * fit)), h: Math.max(1, Math.round(height * fit)) };
                const before = replace ? editor.getShape<TLImageShape>(replace) : undefined;
                editor.markHistoryStoppingPoint('place image');
                editor.run(() => {
                    editor.createAssets([
                        {
                            id: assetId,
                            typeName: 'asset',
                            type: 'image',
                            // No name and no address: the file's row holds the one, and the binding writes the id in the document's own form.
                            props: { w: width, h: height, name: '', isAnimated: false, mimeType: null, src: `${CANVAS_STORE_SRC_PREFIX}${attachmentId}` },
                            meta: {},
                        },
                    ]);
                    if (before?.type === 'image') {
                        // As wide as the one it stands for, in its own proportions, uncropped.
                        const h = Math.max(1, Math.round((before.props.w * size.h) / size.w));
                        editor.updateShape<TLImageShape>({ id: before.id, type: 'image', props: { assetId, h, crop: null } });
                        return;
                    }
                    const at = point ?? editor.getViewportPageBounds().center;
                    const id = createShapeId();
                    editor.createShape<TLImageShape>({ id, type: 'image', x: at.x - size.w / 2 + offset, y: at.y - size.h / 2 + offset, props: { ...size, assetId } });
                    if (kind === 'electricalDesign') {
                        // An underlay lies under everything and is locked, so the layouts and symbols over it can be worked on.
                        editor.sendToBack([id]);
                        editor.store.update(id, (placed) => ({ ...placed, isLocked: true }));
                        editor.selectNone();
                    } else {
                        editor.select(id);
                    }
                    offset += 24;
                });
            } catch (err) {
                const refused = refusalOf(err);
                toast.error(refused?.message ?? (refused?.status === 413 ? t('canvas.images.tooLarge') : t('canvas.images.uploadFailed')));
            }
        }
    };
    const takeImages: TakeImages = (files, at) => {
        if (placing) void placeImages(files, at);
    };

    /**
     * The shapes items were made from become those items' shapes, their connectors
     * kept, and a symbol is linked to its item, in one step of the undo history;
     * answers the items left without a place (a bill of materials line's has none).
     */
    const convertShapes = (created: readonly CanvasCreatedItem[]): CanvasCreatedItem[] => {
        const editor = editorRef.current;
        if (!editor || bindingRef.current?.status().mode !== 'editing') return [...created];
        const made = created.flatMap((c) => ('shapeId' in c ? [c] : []));
        const found = made.map((c) => ({ workItemId: c.workItemId, shape: editor.getShape(c.shapeId as TLShapeId) }));
        const links = found.flatMap(({ workItemId, shape }) => (shape && isSymbol(shape) ? [{ ...shape, props: { ...shape.props, workItemId } } as TLShape] : []));
        const linked = new Set(links.map(linkOf));
        const shapes = found.flatMap(({ shape }) => (shape && isConvertibleShapeType(shape.type) ? [shape] : []));
        const plan = planConversion(
            made.filter((c) => !linked.has(c.workItemId)),
            new Map(shapes.map((s) => [s.id as string, s as unknown as ConvertibleShape])),
            shapes.flatMap((s) => editor.getBindingsToShape(s, 'arrow') as unknown as ConvertibleBinding[]),
            () => createShapeId(),
        );
        if (plan.create.length > 0 || links.length > 0) {
            editor.markHistoryStoppingPoint('create work items');
            editor.run(
                () => {
                    editor.store.put(links);
                    editor.createShapes(plan.create as unknown as TLShapePartial[]);
                    editor.updateBindings(plan.rebind.map(({ id, type, toId }) => ({ id, type, toId })) as unknown as TLBindingUpdate[]);
                    editor.deleteShapes(plan.remove as TLShapeId[]);
                    editor.select(...plan.create.map((s) => s.id as TLShapeId), ...links.map((s) => s.id));
                },
                { ignoreShapeLock: true },
            );
        }
        const skipped = new Set(plan.skipped);
        return created.filter((c) => 'line' in c || skipped.has(c.workItemId));
    };

    const onCreated = (created: CanvasCreatedItem[]) => {
        let unplaced = convertShapes(created);
        // A line's item has no shape to take the place of: it gets one of its own.
        const lines = unplaced.filter((c) => 'line' in c);
        if (lines.length > 0 && placeItems(lines.map((c) => c.workItemId))) unplaced = unplaced.filter((c) => !('line' in c));
        const keys = (list: readonly CanvasCreatedItem[]) => list.map((c) => c.key).join(', ');
        if (unplaced.length === 0) toast.success(t('canvas.items.created', { count: created.length, keys: keys(created) }));
        else {
            toast.warning(t('canvas.items.notPlaced', { count: unplaced.length, keys: keys(unplaced) }), {
                duration: Infinity,
                action: { label: t('canvas.items.placeThem'), onClick: () => void placeItems(unplaced.map((c) => c.workItemId)) },
            });
        }
    };

    const tidyUp = async (direction: TidyDirection) => {
        try {
            const { runTidyUp } = await import('@/lib/pm/canvas/tidy-up');
            const editor = editorRef.current;
            if (!editor || bindingRef.current?.status().mode !== 'editing') return;
            if (runTidyUp(editor as unknown as TidyEditorLike, direction) === 0) toast.info(t('canvas.tools.nothingToTidy'));
        } catch {
            toast.error(t('canvas.tools.tidyFailed'));
        }
    };

    const exportDrawing = async (format: CanvasDrawingExport['format'], picked: 'light' | 'dark') => {
        try {
            const { exportCanvas, EmptyCanvasExportError } = await import('@/lib/pm/canvas/export');
            const editor = editorRef.current;
            if (!editor) return;
            await exportCanvas(editor as unknown as ExportEditorLike, { format, theme: picked }, recordExport).catch((err: unknown) => {
                if (!(err instanceof EmptyCanvasExportError)) throw err;
                toast.info(t('canvas.tools.nothingToExport'));
            });
        } catch {
            toast.error(t('canvas.tools.exportFailed'));
        }
    };

    const takeItem: TakeItem = (text, point) => {
        if (variant !== 'editor' || !items?.affordances.placeItems || bindingRef.current?.status().mode !== 'editing') return false;
        const named = pastedItem(text, { origin: window.location.origin, tenantSlug });
        if (named) void placePasted(named, point);
        return named !== null;
    };

    // Read by what the editor keeps from its mount.
    const latest = useRef({ editable, onStatus, takeItem, takeImages });
    useLayoutEffect(() => {
        latest.current = { editable, onStatus, takeItem, takeImages };
        pictures.current = pictureOf;
        names.current = {
            of(id) {
                const ref = refs.get(id);
                return ref?.access === 'read' ? { key: ref.key, title: ref.title } : null;
            },
            noAccess: t('editor.refs.noAccess'),
        };
    });

    // The person's access changed: the binding and the editor follow it.
    useEffect(() => {
        bindingRef.current?.setEditable(editable);
        editorRef.current?.updateInstanceState({ isReadonly: bindingRef.current?.status().mode !== 'editing' });
    }, [editable]);

    const onMount = (editor: Editor) => {
        editorRef.current = editor;
        ITEM_NAMES.set(editor, names);
        ELECTRICAL_WORDS.set(editor, electricalWords);
        closeExternalContent(
            editor,
            kind,
            (count) => bindingRef.current?.noteRefused(count),
            (text, point) => latest.current.takeItem(text, point),
            (files, at) => latest.current.takeImages(files, at),
        );
        const binding = bindCanvas({
            doc,
            store: editor.store as unknown as CanvasStoreLike,
            kind,
            editable: latest.current.editable,
            onStatus: (status) => {
                editor.updateInstanceState({ isReadonly: status.mode !== 'editing' });
                setMode(status.mode);
                latest.current.onStatus(status);
            },
        });
        bindingRef.current = binding;
        setMode(binding.status().mode);
        if (variant === 'editor' && kind === 'electricalDesign') setDesigned(editor);
        const stopOwn = variant === 'editor' && provider ? shareOwnPresence(editor, provider) : undefined;
        const stopPeers = provider ? showPeers(editor, provider) : undefined;
        // The items the canvas names (one read of them all) and how many shapes hold or link one (the cap's room).
        let held = '';
        const stopItems = react('canvas work items', () => {
            const items = heldItemsOf(editor);
            setItemShapes(items.length);
            const ids = [...new Set(items)].sort();
            if (ids.join() !== held) {
                held = ids.join();
                onItemIds(ids);
            }
        });
        let selected = JSON.stringify(NO_CANVAS_SELECTION);
        const stopSelection = react('canvas work item selection', () => {
            const next = readSelection(editor);
            if (JSON.stringify(next) !== selected) {
                selected = JSON.stringify(next);
                setSelection(next);
            }
        });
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
            stopItems();
            stopSelection();
            stopOwn?.();
            stopPeers?.();
            binding.destroy();
            bindingRef.current = null;
            editorRef.current = null;
            setDesigned(null);
        };
    };

    const from = dialog?.kind === 'dependency' ? refs.get(dialog.fromItemId) : undefined;
    const to = dialog?.kind === 'dependency' ? refs.get(dialog.toItemId) : undefined;
    const room = itemShapeRoom(itemShapes);
    const closeDialog = () => setDialog(null);
    return (
        <div className="flex h-full w-full flex-col" data-variant={variant}>
            {variant === 'editor' && items && (
                <div className="flex flex-wrap items-center gap-tight p-2 empty:hidden">
                    <CanvasItemsBar
                        affordances={items.affordances}
                        editable={mode === 'editing'}
                        selection={selection}
                        onAdd={() => setDialog({ kind: 'add' })}
                        onCreate={() => setDialog({ kind: 'create', shapes: selection.convertible })}
                        onDependency={() => selection.connector && setDialog({ kind: 'dependency', ...selection.connector })}
                    />
                    <CanvasTools
                        affordances={items.affordances}
                        editable={mode === 'editing'}
                        selected={selection.count}
                        onTidyUp={(direction) => void tidyUp(direction)}
                        onExport={(format, picked) => void exportDrawing(format, picked)}
                    />
                </div>
            )}
            {variant === 'preview' && exportable && (
                <div className="p-2">
                    <CanvasTools affordances={{ tidyUp: false, export: true }} editable={false} selected={selection.count} onTidyUp={() => undefined} onExport={(format, picked) => void exportDrawing(format, picked)} />
                </div>
            )}
            <div className="flex min-h-0 w-full flex-1">
                <div className="min-w-0 flex-1">
                    <ElectricalMarksContext.Provider value={marks}>
                        <TakesImages.Provider value={placing}>
                            <Tldraw
                                user={user}
                                options={TLDRAW_OPTIONS[kind]}
                                overrides={TLDRAW_OVERRIDES[kind]}
                                components={TLDRAW_COMPONENTS}
                                shapeUtils={SHAPE_UTILS}
                                bindingUtils={BINDING_UTILS}
                                tools={TOOLS}
                                assetUrls={ASSET_URLS}
                                textOptions={TEXT_OPTIONS}
                                assets={assetStore}
                                acceptedImageMimeTypes={placing ? IMAGE_FILE_TYPES : NO_FILE_TYPES}
                                acceptedVideoMimeTypes={NO_FILE_TYPES}
                                hideUi={variant === 'preview'}
                                onMount={onMount}
                            />
                        </TakesImages.Provider>
                    </ElectricalMarksContext.Provider>
                </div>
                {designed && items?.electrical && (
                    <ElectricalDesign pageId={pageId} editor={designed} runtime={ELECTRICAL_RUNTIME} editable={mode === 'editing'} onMarks={setMarks} recordExport={(scope) => recordExport({ format: 'csv', scope })} onAddUnderlay={placing ? (files) => void placeImages(files, {}) : null} items={{ mayLink: items.affordances.placeItems, mayCreate: items.affordances.createWorkItems, room, onCreate: (rows) => setDialog({ kind: 'create', shapes: rows }) }} />
                )}
            </div>
            {dialog?.kind === 'add' && <AddWorkItemDialog room={room} onPlace={(ids) => void placeItems(ids)} onClose={closeDialog} />}
            {dialog?.kind === 'create' && items && (
                <CreateWorkItemsDialog
                    pageId={pageId}
                    projectId={items.projectId}
                    shapes={dialog.shapes}
                    description={kind === 'electricalDesign' ? t('canvas.items.createDescriptionElectrical') : undefined}
                    room={room}
                    onCreated={onCreated}
                    onClose={closeDialog}
                />
            )}
            {from?.access === 'read' && to?.access === 'read' && (
                <AddDependencyDialog
                    from={from}
                    to={to}
                    onAdd={async (fromId, toId) => {
                        try {
                            await addDependency(fromId, toId);
                            toast.success(t('canvas.items.dependencyAdded', { from: from.key, to: to.key }));
                            return null;
                        } catch (err) {
                            return err instanceof ApiClientError && err.reason ? err.reason : t('canvas.items.dependencyFailed');
                        }
                    }}
                    onClose={closeDialog}
                />
            )}
        </div>
    );
}
