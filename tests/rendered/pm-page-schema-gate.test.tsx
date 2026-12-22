/**
 * The page editor of an older release on a page of a later one (Islestone module
 * A25c; the module's own, `gated-collaboration.ts`), over a real Yjs document:
 * y-tiptap deletes what its editor's schema lacks, for everybody, so
 *
 *   1. the editor binds to a document of its own revision, and there a node no
 *      release knows is still taken out (the hazard this gate is about);
 *   2. it never binds to a document of a later revision;
 *   3. one bound already is closed before it reads the change that brings the
 *      later revision AND a later editor's node together, as a tab that slept
 *      through a release gets them.
 */
import { act } from '@testing-library/react';
import { Editor } from '@tiptap/react';
import * as Y from 'yjs';

import { GatedCollaboration } from '@/components/pm/pages/editor/gated-collaboration';
import { PAGE_FRAGMENT, PAGE_SCHEMA_REVISION, pageSchemaExtensions } from '@/lib/pm/pages/schema';
import { statePageRevision } from '@/lib/pm/pages/schema-revision';

const editors: Editor[] = [];
afterEach(() => {
    for (const editor of editors.splice(0)) if (!editor.isDestroyed) editor.destroy();
});

const open = (doc: Y.Doc) => {
    const editor = new Editor({ element: document.createElement('div'), extensions: [...pageSchemaExtensions(), GatedCollaboration.configure({ document: doc, field: PAGE_FRAGMENT })] });
    editors.push(editor);
    return editor;
};
const textOf = (doc: Y.Doc) => doc.getXmlFragment(PAGE_FRAGMENT).toString().toLowerCase();

/** The document as another browser holds it: written there, and sent to this one as one change. */
function elsewhere(doc: Y.Doc, change: (doc: Y.Doc) => void): void {
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(doc));
    change(other);
    act(() => Y.applyUpdate(doc, Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc)), 'provider'));
}
const writeLaterNode = (doc: Y.Doc) => {
    const p = new Y.XmlElement('paragraph');
    p.insert(0, [new Y.XmlText('Kept')]);
    doc.getXmlFragment(PAGE_FRAGMENT).insert(0, [p, new Y.XmlElement('fromALaterRelease')]);
};

function served(revision: number): Y.Doc {
    const doc = new Y.Doc();
    statePageRevision(doc, revision);
    return doc;
}

describe("a page editor and a later release's page", () => {
    it('writes into a document of its own revision, where an unknown node does not live', () => {
        const doc = served(PAGE_SCHEMA_REVISION);
        const editor = open(doc);
        act(() => void editor.commands.insertContent('Typed here'));
        expect(textOf(doc)).toContain('typed here');
        elsewhere(doc, writeLaterNode);
        expect(editor.getText()).toContain('Kept');
        expect(textOf(doc)).not.toContain('fromalaterrelease');
    });

    it('never binds to a document of a later revision', () => {
        const doc = served(PAGE_SCHEMA_REVISION + 1);
        writeLaterNode(doc);
        const editor = open(doc);
        act(() => void editor.commands.insertContent('Typed here'));
        expect(textOf(doc)).toBe('<paragraph>kept</paragraph><fromalaterrelease></fromalaterrelease>');
    });

    it('is closed before it reads the change that brings the later revision', () => {
        const doc = served(PAGE_SCHEMA_REVISION);
        const editor = open(doc);
        act(() => void editor.commands.insertContent('Typed before the release'));
        elsewhere(doc, (other) => {
            statePageRevision(other, PAGE_SCHEMA_REVISION + 1);
            writeLaterNode(other);
        });
        expect(editor.isDestroyed).toBe(true);
        expect(textOf(doc)).toContain('<paragraph>kept</paragraph><fromalaterrelease></fromalaterrelease>');
        expect(textOf(doc)).toContain('typed before the release');
        // What comes after finds no editor either.
        elsewhere(doc, writeLaterNode);
        expect(textOf(doc).match(/<fromalaterrelease>/g)).toHaveLength(2);
    });
});
