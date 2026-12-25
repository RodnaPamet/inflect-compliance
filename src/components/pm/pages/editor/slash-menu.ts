/**
 * The page editor's slash menu (Islestone module A25; Islestone's
 * `slash-menu.ts`, sub-phase 4.1b, same licensor; its owner decisions 351 and
 * 352): `/` at a line's start or after a space lists the page's blocks,
 * filtered as the person types; choosing one turns the line into it.
 *
 * Islestone draws this from `@tiptap/suggestion`, which this repository does
 * not carry; as for the item text's `@` (`../../item-text/person-suggestion.ts`)
 * the plugin is written here on ProseMirror's own state: the text from the `/`
 * to the caret is the query. The keys are the editor's own, never a window
 * listener, and the list is drawn by React from what `onState` is handed.
 *
 * The entries that name an item or a page (A26c) ask which one through
 * `onReference`; "Mention person" writes the `@` that lists the people.
 * "Image" (A32h) opens the file dialog, and is listed only where images are taken
 * (`images`). Islestone's "Create work item" is not here yet. There is no
 * checkbox-list entry: tracked work is a work item (decision 352).
 */
import { Extension, type Editor, type Range } from '@tiptap/react';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';

/** One entry: its copy key under `modules.pm.pages.editor.slash`, extra words to find it by, and what it does. */
export interface SlashItem {
    id: string;
    keywords: readonly string[];
    run: (editor: Editor, range: Range, refer: (kind: ReferenceKind) => void, openImages: () => void) => void;
}

/** What a reference entry asks the person to pick: an item to embed or to mention, or a page. */
export type ReferenceKind = 'embed' | 'mention' | 'page';

const start = (editor: Editor, range: Range) => editor.chain().focus().deleteRange(range);

const IMAGE_ITEM = 'image';

export const SLASH_ITEMS: readonly SlashItem[] = [
    { id: 'text', keywords: ['paragraph', 'plain'], run: (e, r) => start(e, r).setParagraph().run() },
    { id: 'heading1', keywords: ['h1', 'title'], run: (e, r) => start(e, r).setHeading({ level: 1 }).run() },
    { id: 'heading2', keywords: ['h2', 'subtitle'], run: (e, r) => start(e, r).setHeading({ level: 2 }).run() },
    { id: 'heading3', keywords: ['h3'], run: (e, r) => start(e, r).setHeading({ level: 3 }).run() },
    { id: 'bulletList', keywords: ['ul', 'unordered', 'bullets'], run: (e, r) => start(e, r).toggleBulletList().run() },
    { id: 'numberedList', keywords: ['ol', 'ordered', 'numbers'], run: (e, r) => start(e, r).toggleOrderedList().run() },
    { id: 'quote', keywords: ['blockquote'], run: (e, r) => start(e, r).toggleBlockquote().run() },
    { id: 'codeBlock', keywords: ['code', 'pre'], run: (e, r) => start(e, r).toggleCodeBlock().run() },
    { id: 'divider', keywords: ['hr', 'rule', 'line'], run: (e, r) => start(e, r).setHorizontalRule().run() },
    { id: 'table', keywords: ['grid', 'columns'], run: (e, r) => start(e, r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    { id: 'toggle', keywords: ['details', 'fold', 'collapse'], run: (e, r) => start(e, r).setDetails().run() },
    { id: 'callout', keywords: ['note', 'info', 'warning', 'highlight'], run: (e, r) => start(e, r).wrapIn('callout', { tone: 'info' }).run() },
    { id: IMAGE_ITEM, keywords: ['picture', 'photo', 'png', 'jpeg'], run: (e, r, _refer, openImages) => { start(e, r).run(); openImages(); } },
    { id: 'tableOfContents', keywords: ['toc', 'contents', 'outline'], run: (e, r) => start(e, r).insertContent({ type: 'tableOfContents' }).run() },
    { id: 'workItem', keywords: ['embed', 'task', 'issue', 'ticket'], run: (e, r, refer) => { start(e, r).run(); refer('embed'); } },
    { id: 'mentionWorkItem', keywords: ['chip', 'task', 'issue', 'ticket'], run: (e, r, refer) => { start(e, r).run(); refer('mention'); } },
    { id: 'linkPage', keywords: ['wiki', 'reference'], run: (e, r, refer) => { start(e, r).run(); refer('page'); } },
    { id: 'mentionPerson', keywords: ['at', 'people', 'someone'], run: (e, r) => start(e, r).insertContent('@').run() },
];

/** The entries a query keeps, by their label or a keyword, in order; "Image" only where images are taken. */
export function filterSlashItems(query: string, labelOf: (id: string) => string, takesImages = false): SlashItem[] {
    // A space at the end is part of the query: "heading " still names three entries, "quote " none, so the menu closes.
    const q = query.toLowerCase();
    const offered = SLASH_ITEMS.filter((item) => takesImages || item.id !== IMAGE_ITEM);
    if (!q) return offered;
    return offered.filter((item) => labelOf(item.id).toLowerCase().includes(q) || item.keywords.some((k) => k.startsWith(q)));
}

/** A query longer than this is no entry's name. */
const QUERY_MAX = 40;

/**
 * The `/` a caret is writing after: at a line's start or after a space, with
 * the words since. An entry's name may be several words, so one space between
 * them is part of the query; words that name no entry list nothing.
 */
export function slashQueryAt(before: string): { at: number; query: string } | null {
    const m = /(?:^|\s)\/((?:[^\s/]+(?:[^\S\n][^\s/]+)*[^\S\n]?)?)$/.exec(before);
    if (!m || m[1]!.length > QUERY_MAX) return null;
    return { at: before.length - m[1]!.length - 1, query: m[1]!.replace(/\s/g, ' ') };
}

/** What the popup draws: the entries, the one chosen, and where the `/` is. */
export interface SlashMenuState {
    items: readonly SlashItem[];
    selected: number;
    /** The `/`'s place on the screen, measured when asked. */
    at: () => DOMRect;
    choose: (index: number) => void;
    /** Closes the menu for this `/`, as Escape does. */
    close: () => void;
}

export interface SlashMenuOptions {
    /** The list's element id, which its options' ids begin with. */
    listId: string;
    labelOf: (id: string) => string;
    /** Asks which item or page an entry names; it stands where the caret is. */
    onReference: (kind: ReferenceKind) => void;
    /** Opens the file dialog for images; `null` while the page takes none from this person. */
    images: () => (() => void) | null;
    /** Receives the menu's state as it opens, changes and closes (`null`). */
    onState: (state: SlashMenuState | null) => void;
}

/** The option's element id. */
export const slashOptionId = (listId: string, index: number): string => `${listId}-${index}`;

interface Open {
    from: number;
    to: number;
    items: readonly SlashItem[];
    selected: number;
}

interface MenuState {
    open: Open | null;
    /** The `/` whose menu the person closed: it stays closed while they write on. */
    closedAt: number | null;
}

type MenuMeta = { select: number } | { close: true };

const EMPTY: MenuState = { open: null, closedAt: null };
export const slashMenuKey = new PluginKey<MenuState>('pmSlashMenu');

function openOf(state: EditorState, { labelOf, images }: SlashMenuOptions): Open | null {
    const { selection } = state;
    if (!selection.empty) return null;
    const { $from } = selection;
    // Not inside a code block or inline code: a slash there is code.
    if (!$from.parent.isTextblock || $from.parent.type.spec.code || $from.marks().some((m) => m.type.spec.code)) return null;
    // A leaf (a line break) stands for one character, so an offset in the text is one in the block.
    const found = slashQueryAt($from.parent.textBetween(0, $from.parentOffset, undefined, '\n'));
    if (!found) return null;
    return { from: $from.start() + found.at, to: $from.pos, items: filterSlashItems(found.query, labelOf, images() !== null), selected: 0 };
}

export const SlashMenu = Extension.create<SlashMenuOptions>({
    name: 'pmSlashMenu',

    addOptions() {
        return { listId: 'pm-slash', labelOf: (id: string) => id, onReference: () => undefined, images: () => null, onState: () => undefined };
    },

    addProseMirrorPlugins() {
        const { options } = this;
        const { listId, onReference, onState } = options;
        const editor: Editor = this.editor;
        const shown = (state: EditorState): Open | null => {
            const open = slashMenuKey.getState(state)?.open ?? null;
            return open && open.items.length > 0 ? open : null;
        };
        const choose = (index: number) => {
            const open = shown(editor.state);
            const item = open?.items[index];
            if (open && item) item.run(editor, { from: open.from, to: open.to }, onReference, options.images() ?? (() => undefined));
        };
        const tell = (meta: MenuMeta) => editor.view.dispatch(editor.state.tr.setMeta(slashMenuKey, meta));
        const close = () => tell({ close: true });
        return [
            new Plugin<MenuState>({
                key: slashMenuKey,
                state: {
                    init: () => EMPTY,
                    apply(tr, prev, _before, state) {
                        const meta = tr.getMeta(slashMenuKey) as MenuMeta | undefined;
                        if (meta && 'close' in meta) return { open: null, closedAt: prev.open?.from ?? null };
                        if (meta) return prev.open ? { ...prev, open: { ...prev.open, selected: meta.select } } : prev;
                        if (!tr.docChanged && !tr.selectionSet) return prev;
                        const closedAt = prev.closedAt === null ? null : tr.mapping.map(prev.closedAt);
                        const open = openOf(state, options);
                        if (!open) return EMPTY;
                        if (open.from === closedAt) return { open: null, closedAt };
                        const selected = prev.open?.from === open.from ? Math.min(prev.open.selected, Math.max(open.items.length - 1, 0)) : 0;
                        return { open: { ...open, selected }, closedAt: null };
                    },
                },
                props: {
                    attributes(state): Record<string, string> {
                        const open = shown(state);
                        return open ? { 'aria-controls': listId, 'aria-activedescendant': slashOptionId(listId, open.selected) } : {};
                    },
                    handleKeyDown(view, event) {
                        const open = shown(view.state);
                        if (!open) return false;
                        const { items, selected } = open;
                        switch (event.key) {
                            case 'ArrowDown':
                                tell({ select: (selected + 1) % items.length });
                                return true;
                            case 'ArrowUp':
                                tell({ select: (selected - 1 + items.length) % items.length });
                                return true;
                            case 'Enter':
                                choose(selected);
                                return true;
                            case 'Escape':
                                close();
                                return true;
                            default:
                                return false;
                        }
                    },
                },
                view: () => {
                    let last: Open | null = null;
                    return {
                        update(view) {
                            const open = view.editable ? shown(view.state) : null;
                            if (open === last) return;
                            last = open;
                            if (!open) {
                                onState(null);
                                return;
                            }
                            const at = () => {
                                // The document may have become shorter than where the `/` stood.
                                const { left, top, bottom } = view.coordsAtPos(Math.min(open.from, view.state.doc.content.size));
                                return new DOMRect(left, top, 0, bottom - top);
                            };
                            onState({ items: open.items, selected: open.selected, at, choose, close });
                        },
                        destroy: () => onState(null),
                    };
                },
            }),
        ];
    },
});
