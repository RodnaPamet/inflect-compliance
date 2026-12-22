/**
 * The comment bridge (Islestone module A26d; Islestone's `comment-bridge.ts`,
 * sub-phase 4.1d, same licensor; its owner decision 355): how a page's comments
 * panel and its editor, two chunks loaded apart, reach each other without
 * either importing the other.
 *
 * The page's view holds one slot per page. The editor registers a handle that
 * turns the reader's selection into an anchor (two Yjs relative positions,
 * base64) and reads, scrolls to and highlights the live text at an anchor; the
 * panel hands it the open conversations' anchors and is told when the document
 * changes, so a quoted text and "the text was removed" stay current. A click on
 * a highlight asks the panel to show that conversation. Nothing here writes to
 * the document: a highlight is a decoration, never a mark.
 */

/** The text range a root comment is on: two relative positions, base64. */
export interface BridgeAnchor {
    from: string;
    to: string;
}

/** One highlighted conversation: its root's id and anchor. */
export interface BridgeHighlight {
    id: string;
    anchor: BridgeAnchor;
}

/** Why the selection could not become an anchor. */
export type SelectionRefusal = 'empty' | 'notReady';

/** What the editor offers the panel. */
export interface CommentEditorHandle {
    /** The reader's current selection as an anchor and its text, or why not. */
    selectionAnchor(): { anchor: BridgeAnchor; text: string } | { refused: SelectionRefusal };
    /** The live text at an anchor; `null` when the text it was on was removed. */
    textAt(anchor: BridgeAnchor): string | null;
    /** Scroll the page's text at an anchor into view and select it. */
    reveal(anchor: BridgeAnchor): void;
}

type Listener = () => void;

export class CommentBridge {
    private handle: CommentEditorHandle | null = null;
    private highlights: readonly BridgeHighlight[] = [];
    private active: string | null = null;
    private version = 0;
    private readonly listeners = new Set<Listener>();
    private readonly highlightListeners = new Set<Listener>();
    private onShow: ((id: string) => void) | null = null;

    /** The editor registers itself when it mounts and `null` when it goes. */
    setEditor(handle: CommentEditorHandle | null): void {
        this.handle = handle;
        this.changed();
    }

    editor(): CommentEditorHandle | null {
        return this.handle;
    }

    /** The editor calls this when its document changes. */
    changed(): void {
        this.version += 1;
        for (const l of this.listeners) l();
    }

    /** A counter that moves whenever the editor or its document changes (for `useSyncExternalStore`). */
    snapshot(): number {
        return this.version;
    }

    subscribe(listener: Listener): () => void {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** The panel sets the open conversations' anchors and the one it shows. */
    setHighlights(highlights: readonly BridgeHighlight[], active: string | null): void {
        this.highlights = highlights;
        this.active = active;
        for (const l of this.highlightListeners) l();
    }

    currentHighlights(): { highlights: readonly BridgeHighlight[]; active: string | null } {
        return { highlights: this.highlights, active: this.active };
    }

    subscribeHighlights(listener: Listener): () => void {
        this.highlightListeners.add(listener);
        return () => this.highlightListeners.delete(listener);
    }

    /** The panel listens for a click on a highlight. */
    setShowConversation(show: ((id: string) => void) | null): void {
        this.onShow = show;
    }

    /** The editor reports a click on a highlight. */
    showConversation(id: string): void {
        this.onShow?.(id);
    }
}

/**
 * Where a page's bridge lives: a plain object the page's view makes, so the
 * bridge class itself loads only with the editor or the panel, both loaded
 * on demand, never in a page's first load. The first of the
 * two to ask makes the bridge; the other receives the same one.
 */
export interface CommentBridgeSlot {
    bridge?: CommentBridge;
}

export function bridgeOf(slot: CommentBridgeSlot): CommentBridge {
    slot.bridge ??= new CommentBridge();
    return slot.bridge;
}
