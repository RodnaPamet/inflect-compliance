/**
 * `@` in the PM module's item-text editor (Islestone module A12d; Islestone's
 * `PersonSuggestion` and `findPeople`, same licensor): typing `@` lists the
 * people a mention may name, filtered as the person types; choosing one puts
 * a `personMention` node holding their id in the text. After the people come the
 * agents a new comment on a work item may ask (6.3d), whose node is an
 * `agentMention`; `onOpen` says that the list is wanted, so what it offers is
 * read then, and `refind` looks again once it is there.
 *
 * Islestone draws this from `@tiptap/suggestion`, which this repository does
 * not carry, so the plugin is written here on ProseMirror's own state: the
 * text from the `@` to the caret is the query, read again on every change. The
 * keys are the editor's own (arrows, Enter, Tab, Escape), never a window
 * listener, and the list is drawn by React from what `onState` is handed. The
 * text box names the list and its selected person for a screen reader.
 */
import { Extension, type Editor } from '@tiptap/react';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';

/** One person the `@` list offers, or an agent. */
export interface PersonOption {
    id: string;
    label: string;
    agent?: boolean;
}

/** What the `@` list draws. */
export interface PersonPickState {
    items: readonly PersonOption[];
    selected: number;
    /** The `@`'s place on the screen, measured when asked. */
    at: () => DOMRect;
    choose: (index: number) => void;
    /** Closes the list for this `@`, as Escape does. */
    close: () => void;
}

export interface PersonSuggestionOptions {
    /** The list's element id, which its options' ids begin with. */
    listId: string;
    /** Whom to offer for what is written after the `@`, in the text as it stands; the agents last. */
    find: (query: string, doc: PMNode) => readonly PersonOption[];
    onState: (state: PersonPickState | null) => void;
    /** The person wrote an `@`, whether or not anybody is found yet. */
    onOpen: () => void;
}

/** At most this many people the list offers, and as many agents. */
const PEOPLE_SHOWN = 8;
/** A query longer than this is no name. */
const QUERY_MAX = 60;

/** The people one of whose names (or a part of whose address) starts with `query`, case-insensitively. */
export function findPeople(people: readonly PersonOption[], query: string): PersonOption[] {
    const q = query.trim().toLowerCase();
    const out: PersonOption[] = [];
    for (const p of people) {
        const label = p.label.toLowerCase();
        if (!q || label.startsWith(q) || label.includes(` ${q}`) || label.includes(`@${q}`) || label.includes(`.${q}`)) out.push(p);
        if (out.length >= PEOPLE_SHOWN) break;
    }
    return out;
}

/** The option's element id. */
export const personOptionId = (listId: string, index: number): string => `${listId}-${index}`;

/** The `@` a caret is writing after: at a word's start, on its own line. */
export function mentionQueryAt(before: string): { at: number; query: string } | null {
    const m = /(?:^|[\s(])@([^@\n]*)$/.exec(before);
    if (!m || m[1]!.length > QUERY_MAX) return null;
    return { at: before.length - m[1]!.length - 1, query: m[1]! };
}

interface Picking {
    from: number;
    to: number;
    items: readonly PersonOption[];
    selected: number;
}

interface PickPluginState {
    picking: Picking | null;
    /** The `@` whose list the person closed: it stays closed while they write on. */
    closedAt: number | null;
}

type PickMeta = { select: number } | { close: true } | { refind: true };

const pickKey = new PluginKey<PickPluginState>('pmPersonSuggestion');
const EMPTY: PickPluginState = { picking: null, closedAt: null };

/** Look again for the open list, when whom it may offer has changed. */
export function refind(editor: Editor): void {
    if (pickKey.getState(editor.state)?.picking) editor.view.dispatch(editor.state.tr.setMeta(pickKey, { refind: true } satisfies PickMeta));
}

function pickingOf(state: EditorState, find: PersonSuggestionOptions['find']): Picking | null {
    const { selection } = state;
    if (!selection.empty) return null;
    const { $from } = selection;
    if (!$from.parent.isTextblock || $from.parent.type.spec.code || $from.marks().some((m) => m.type.spec.code)) return null;
    // A leaf (a mention, a line break) stands for one character, so an offset in the text is one in the block.
    const found = mentionQueryAt($from.parent.textBetween(0, $from.parentOffset, undefined, '\n'));
    if (!found) return null;
    return { from: $from.start() + found.at, to: $from.pos, items: find(found.query, state.doc), selected: 0 };
}

/** The option selected before, or the last one there now is. */
const within = (items: readonly PersonOption[], selected: number) => Math.min(selected, Math.max(items.length - 1, 0));

export const PersonSuggestion = Extension.create<PersonSuggestionOptions>({
    name: 'pmPersonSuggestion',

    addOptions() {
        return { listId: 'pm-people', find: () => [], onState: () => undefined, onOpen: () => undefined };
    },

    addProseMirrorPlugins() {
        const { listId, find, onState, onOpen } = this.options;
        const editor: Editor = this.editor;
        const shown = (state: EditorState): Picking | null => {
            const picking = pickKey.getState(state)?.picking ?? null;
            return picking && picking.items.length > 0 ? picking : null;
        };
        const choose = (index: number) => {
            const picking = shown(editor.state);
            const person = picking?.items[index];
            if (!picking || !person) return;
            editor
                .chain()
                .focus()
                .insertContentAt({ from: picking.from, to: picking.to }, [
                    { type: person.agent ? 'agentMention' : 'personMention', attrs: { id: person.id } },
                    { type: 'text', text: ' ' },
                ])
                .run();
        };
        const tell = (meta: PickMeta) => editor.view.dispatch(editor.state.tr.setMeta(pickKey, meta));
        const close = () => tell({ close: true });
        return [
            new Plugin<PickPluginState>({
                key: pickKey,
                state: {
                    init: () => EMPTY,
                    apply(tr, prev, _before, state) {
                        const meta = tr.getMeta(pickKey) as PickMeta | undefined;
                        if (meta && 'close' in meta) return { picking: null, closedAt: prev.picking?.from ?? null };
                        if (meta && 'refind' in meta) {
                            const again = prev.picking && pickingOf(state, find);
                            return again && prev.picking ? { ...prev, picking: { ...again, selected: within(again.items, prev.picking.selected) } } : prev;
                        }
                        if (meta) return prev.picking ? { ...prev, picking: { ...prev.picking, selected: meta.select } } : prev;
                        if (!tr.docChanged && !tr.selectionSet) return prev;
                        const closedAt = prev.closedAt === null ? null : tr.mapping.map(prev.closedAt);
                        const picking = pickingOf(state, find);
                        if (!picking) return EMPTY;
                        if (picking.from === closedAt) return { picking: null, closedAt };
                        const selected = prev.picking?.from === picking.from ? within(picking.items, prev.picking.selected) : 0;
                        return { picking: { ...picking, selected }, closedAt: null };
                    },
                },
                props: {
                    attributes(state): Record<string, string> {
                        const picking = shown(state);
                        return picking ? { 'aria-controls': listId, 'aria-activedescendant': personOptionId(listId, picking.selected) } : {};
                    },
                    handleKeyDown(view, event) {
                        const picking = shown(view.state);
                        if (!picking) return false;
                        const { items, selected } = picking;
                        switch (event.key) {
                            case 'ArrowDown':
                                tell({ select: (selected + 1) % items.length });
                                return true;
                            case 'ArrowUp':
                                tell({ select: (selected - 1 + items.length) % items.length });
                                return true;
                            case 'Enter':
                            case 'Tab':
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
                    let last: Picking | null = null;
                    let open = false;
                    return {
                        update(view) {
                            const wasOpen = open;
                            open = !!pickKey.getState(view.state)?.picking;
                            if (open && !wasOpen) onOpen();
                            const picking = shown(view.state);
                            if (picking === last) return;
                            last = picking;
                            if (!picking) {
                                onState(null);
                                return;
                            }
                            const at = () => {
                                // The text may have become shorter than where the `@` stood.
                                const { left, top, bottom } = view.coordsAtPos(Math.min(picking.from, view.state.doc.content.size));
                                return new DOMRect(left, top, 0, bottom - top);
                            };
                            onState({ items: picking.items, selected: picking.selected, at, choose, close });
                        },
                        destroy: () => onState(null),
                    };
                },
            }),
        ];
    },
});
