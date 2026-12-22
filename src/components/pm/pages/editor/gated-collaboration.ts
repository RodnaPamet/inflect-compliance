/**
 * The page editor's Yjs binding, kept off a document of a later page schema
 * (Islestone module A25c; the module's own). y-tiptap deletes from the shared
 * document what its editor's schema lacks, for everybody, so an editor of an
 * older release may not even read such a document through it
 * (`src/lib/pm/pages/schema-revision.ts`).
 *
 * The page's body never opens an editor on one (`use-text-page.ts`). This holds
 * the moment between: a tab that was asleep through a release gets the newer
 * server's statement and what a newer editor wrote in ONE Yjs change, and the
 * binding would read it before React has drawn anything. So the editor closes
 * before the change's observers run, and the page's body then says why.
 */
import Collaboration from '@tiptap/extension-collaboration';
import { Plugin } from '@tiptap/pm/state';
import type * as Y from 'yjs';

import { pageRevisionStanding } from '@/lib/pm/pages/schema-revision';

export const GatedCollaboration = Collaboration.extend({
    addProseMirrorPlugins() {
        const { editor } = this;
        const doc = this.options.document as Y.Doc;
        const newer = () => pageRevisionStanding(doc) === 'newer';
        if (newer()) return [];
        const close = () => {
            if (newer()) editor.destroy();
        };
        return [
            ...(this.parent?.() ?? []),
            new Plugin({
                view: () => {
                    doc.on('beforeObserverCalls', close);
                    return { destroy: () => doc.off('beforeObserverCalls', close) };
                },
            }),
        ];
    },
});
