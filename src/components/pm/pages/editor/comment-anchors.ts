/**
 * Comment anchors in the page editor (Islestone module A26d; Islestone's
 * `comment-anchors.ts`, sub-phase 4.1d, same licensor; its owner decision 355).
 *
 * An anchor is two Yjs relative positions (base64): they follow the text as
 * people edit it together, and hold Yjs ids and clocks, never the text. This
 * module turns the reader's selection into one, reads the live range of one
 * back (none when the text it was on was removed), and draws each open
 * conversation's range as a decoration: never a mark, so commenting writes
 * nothing to the document, a reader who may comment but not edit can comment,
 * and a comment's text never enters the Yjs state.
 */
import { Extension, type Editor } from '@tiptap/react';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import { absolutePositionToRelativePosition, relativePositionToAbsolutePosition, ySyncPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';

import { COMMENT_ANCHOR_MAX, COMMENT_ANCHOR_PATTERN } from '@/lib/pm/pages/comments';

import type { BridgeAnchor, BridgeHighlight, CommentBridge, CommentEditorHandle } from '../comments/comment-bridge';

function toBase64(bytes: Uint8Array): string {
    let s = '';
    for (const b of bytes) s += String.fromCharCode(b);
    return btoa(s);
}

function fromBase64(text: string): Uint8Array | null {
    if (text.length > COMMENT_ANCHOR_MAX || !COMMENT_ANCHOR_PATTERN.test(text)) return null;
    try {
        const s = atob(text);
        const out = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i += 1) out[i] = s.charCodeAt(i);
        return out;
    } catch {
        return null;
    }
}

/** A position of the editor's document as a relative position, base64; `null` before the binding is ready. */
export function encodeAnchorPosition(state: EditorState, pos: number): string | null {
    const sync = ySyncPluginKey.getState(state);
    if (!sync?.binding) return null;
    try {
        const encoded = toBase64(Y.encodeRelativePosition(absolutePositionToRelativePosition(pos, sync.type, sync.binding.mapping)));
        return encoded.length <= COMMENT_ANCHOR_MAX ? encoded : null;
    } catch {
        return null;
    }
}

/** The live range an anchor is on, or `null`: the binding is not ready, or the text was removed. */
export function anchorRange(state: EditorState, anchor: BridgeAnchor): { from: number; to: number } | null {
    const sync = ySyncPluginKey.getState(state);
    if (!sync?.binding) return null;
    const fromBytes = fromBase64(anchor.from);
    const toBytes = fromBase64(anchor.to);
    if (!fromBytes || !toBytes) return null;
    try {
        const from = relativePositionToAbsolutePosition(sync.doc, sync.type, Y.decodeRelativePosition(fromBytes), sync.binding.mapping);
        const to = relativePositionToAbsolutePosition(sync.doc, sync.type, Y.decodeRelativePosition(toBytes), sync.binding.mapping);
        if (from === null || to === null || to <= from || to > state.doc.content.size) return null;
        return { from, to };
    } catch {
        return null;
    }
}

/** At most this many characters of anchored text are quoted in the panel. */
const QUOTE_MAX = 300;

function textBetween(state: EditorState, from: number, to: number): string {
    const text = state.doc.textBetween(from, to, ' ', ' ').replace(/\s+/g, ' ').trim();
    return text.length > QUOTE_MAX ? `${text.slice(0, QUOTE_MAX)}…` : text;
}

/** The editor's selection, or the browser's inside the editor (a read-only editor keeps no selection of its own). */
function selectedRange(editor: Editor): { from: number; to: number } | null {
    const { from, to } = editor.state.selection;
    if (to > from) return { from, to };
    const dom = typeof window !== 'undefined' ? window.getSelection() : null;
    if (!dom || dom.rangeCount === 0 || dom.isCollapsed) return null;
    const range = dom.getRangeAt(0);
    const root = editor.view.dom;
    if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null;
    try {
        const a = editor.view.posAtDOM(range.startContainer, range.startOffset);
        const b = editor.view.posAtDOM(range.endContainer, range.endOffset);
        return b > a ? { from: a, to: b } : null;
    } catch {
        return null;
    }
}

/** The handle the editor registers with the bridge. */
export function commentEditorHandle(editor: Editor): CommentEditorHandle {
    return {
        selectionAnchor() {
            if (editor.isDestroyed) return { refused: 'notReady' };
            const range = selectedRange(editor);
            if (!range) return { refused: 'empty' };
            const text = textBetween(editor.state, range.from, range.to);
            if (!text) return { refused: 'empty' };
            const from = encodeAnchorPosition(editor.state, range.from);
            const to = encodeAnchorPosition(editor.state, range.to);
            if (!from || !to) return { refused: 'notReady' };
            return { anchor: { from, to }, text };
        },
        textAt(anchor) {
            if (editor.isDestroyed) return null;
            const range = anchorRange(editor.state, anchor);
            if (!range) return null;
            const text = textBetween(editor.state, range.from, range.to);
            return text || null;
        },
        reveal(anchor) {
            if (editor.isDestroyed) return;
            const range = anchorRange(editor.state, anchor);
            if (!range) return;
            editor.chain().setTextSelection(range).scrollIntoView().run();
            const node = editor.view.domAtPos(range.from).node;
            const el = node instanceof Element ? node : node.parentElement;
            el?.scrollIntoView?.({ block: 'center' });
        },
    };
}

export const commentAnchorsKey = new PluginKey<DecorationSet>('pmCommentAnchors');

function decorations(state: EditorState, highlights: readonly BridgeHighlight[], active: string | null): DecorationSet {
    const decos: Decoration[] = [];
    for (const h of highlights) {
        const range = anchorRange(state, h.anchor);
        if (!range) continue;
        decos.push(
            Decoration.inline(range.from, range.to, {
                class: h.id === active ? 'pm-page-comment-anchor pm-page-comment-anchor-active' : 'pm-page-comment-anchor',
                'data-comment-id': h.id,
            }),
        );
    }
    return DecorationSet.create(state.doc, decos);
}

export interface CommentAnchorsOptions {
    bridge: CommentBridge | null;
}

/** Highlights the open conversations' anchors, and tells the bridge when the document changes. */
export const CommentAnchors = Extension.create<CommentAnchorsOptions>({
    name: 'pmCommentAnchors',

    addOptions() {
        return { bridge: null };
    },

    addProseMirrorPlugins() {
        const bridge = this.options.bridge;
        if (!bridge) return [];
        const current = () => bridge.currentHighlights();
        return [
            new Plugin<DecorationSet>({
                key: commentAnchorsKey,
                state: {
                    init: (_, state) => decorations(state, current().highlights, current().active),
                    apply: (tr, value, _old, state) => {
                        if (tr.docChanged || tr.getMeta(commentAnchorsKey) || tr.getMeta(ySyncPluginKey)) {
                            const { highlights, active } = current();
                            return decorations(state, highlights, active);
                        }
                        return value.map(tr.mapping, tr.doc);
                    },
                },
                props: {
                    decorations: (state) => commentAnchorsKey.getState(state),
                    handleClick: (_view, _pos, event) => {
                        const target = event.target instanceof Element ? event.target.closest('[data-comment-id]') : null;
                        const id = target?.getAttribute('data-comment-id');
                        if (id) bridge.showConversation(id);
                        return false;
                    },
                },
                view: (view) => {
                    // Redraw when the panel changes what is highlighted.
                    let pending: ReturnType<typeof setTimeout> | null = null;
                    const redraw = () => {
                        pending = null;
                        if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(commentAnchorsKey, true));
                    };
                    const off = bridge.subscribeHighlights(redraw);
                    return {
                        update: (v, prev) => {
                            if (v.state.doc.eq(prev.doc)) return;
                            bridge.changed();
                            // A local edit reaches the Yjs mapping only after this update: draw again once it has.
                            if (pending === null && current().highlights.length > 0) pending = setTimeout(redraw, 0);
                        },
                        destroy: () => {
                            off();
                            if (pending !== null) clearTimeout(pending);
                        },
                    };
                },
            }),
        ];
    },
});
