/**
 * The sample project's page (Islestone module 8.2) is written without the
 * editor's schema, which no route may load. Here the collaboration server's own
 * projection reads the same state, and must make of it what was stored.
 */
import { projectState, pageReferences } from '@/lib/pm/pages/projection';
import { PAGE_FRAGMENT, PAGE_SCHEMA_REVISION } from '@/lib/pm/pages/schema';
import { samplePageBody } from '@/lib/pm/sample/page-body';
import { SAMPLE_ITEMS, SAMPLE_LANGUAGES, type SampleItemKey } from '@/lib/pm/sample/plan';
import { sampleTexts } from '@/lib/pm/sample/texts';
import * as Y from 'yjs';

const ids = Object.fromEntries(SAMPLE_ITEMS.map((item, at) => [item.key, `cmsampleitem${String(at).padStart(12, '0')}`])) as Record<SampleItemKey, string>;

describe.each(SAMPLE_LANGUAGES)('the sample page in %s', (language) => {
    const body = samplePageBody(sampleTexts(language).page.blocks, ids);
    const state = Buffer.from(body.yjsState, 'base64');

    it('is stored as the server would project it, with nothing dropped', () => {
        const projection = projectState(state);
        expect(projection).toMatchObject({ ok: true, drops: { nodes: 0, marks: 0, attributes: 0, links: 0 } });
        if (!projection.ok) return;
        expect(body.contentJson).toBe(JSON.stringify(projection.contentJson));
        expect(body.plainText).toBe(projection.plainText);
        expect([...body.workItemIds]).toEqual(pageReferences(projection.contentJson).workItems);
        expect(body.workItemIds.length).toBeGreaterThan(0);
    });

    it('is of the schema the editor has now, in its fragment, and says its size', () => {
        expect(body.schemaRevision).toBe(PAGE_SCHEMA_REVISION);
        expect(body.stateBytes).toBe(state.byteLength);
        const doc = new Y.Doc();
        Y.applyUpdate(doc, state);
        expect(doc.getXmlFragment(PAGE_FRAGMENT).length).toBe(sampleTexts(language).page.blocks.length);
        doc.destroy();
    });
});
