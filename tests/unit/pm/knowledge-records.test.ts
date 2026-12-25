/**
 * The names the module's records have in the Platform's knowledge store
 * (Islestone module 6.5b2). What moves and removes passages is tested on real
 * rows in `tests/integration/pm-knowledge-marks.test.ts`.
 */
import { KNOWLEDGE_KINDS } from '@/app-layer/repositories/pm/KnowledgeSourceRepository';
import { moduleSourceOf, SOURCE_OF_KIND } from '@/app-layer/usecases/pm/knowledge-records';
import { MODULE_KNOWLEDGE, moduleKnowledgeSource } from '@/lib/modules/knowledge-sources';

const row = (keys: { workItemId?: string; pageId?: string; commentId?: string }) => ({ workItemId: null, pageId: null, commentId: null, ...keys });

it('a row is the record itself, or the comment on it', () => {
    expect(moduleSourceOf(row({ workItemId: 'i' }))).toEqual({ source: 'WorkItem', id: 'i' });
    expect(moduleSourceOf(row({ workItemId: 'i', commentId: 'c' }))).toEqual({ source: 'WorkItemComment', id: 'c' });
    expect(moduleSourceOf(row({ pageId: 'p' }))).toEqual({ source: 'Page', id: 'p' });
    expect(moduleSourceOf(row({ pageId: 'p', commentId: 'c' }))).toEqual({ source: 'PageComment', id: 'c' });
});

it('the names are exactly the sources the module declares to the store', () => {
    expect(Object.keys(SOURCE_OF_KIND).sort()).toEqual([...KNOWLEDGE_KINDS].sort());
    expect(Object.values(SOURCE_OF_KIND).sort()).toEqual(MODULE_KNOWLEDGE.PM!.sources.map((declared) => declared.name).sort());
    for (const name of Object.values(SOURCE_OF_KIND)) expect(moduleKnowledgeSource('PM', name)).toBeDefined();
});
