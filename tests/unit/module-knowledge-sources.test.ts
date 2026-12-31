/**
 * The texts the granted modules offer to the knowledge store (Islestone module
 * 6.5b1). GRC's sources and every module's are filed by name in one column, so
 * no name may be used twice.
 */
import { KNOWLEDGE_SOURCE_MODELS } from '@/app-layer/services/knowledge-sources';
import { moduleKnowledgeOpen } from '@/app-layer/usecases/module-knowledge';
import { pmKnowledge } from '@/app-layer/usecases/pm/knowledge-sources';
import { GRANTED_MODULES } from '@/lib/modules/gate';
import { MODULE_KNOWLEDGE, moduleKnowledgeSource } from '@/lib/modules/knowledge-sources';

const declared = GRANTED_MODULES.flatMap((module) => (MODULE_KNOWLEDGE[module]?.sources ?? []).map((source) => ({ module, name: source.name })));

describe('what the modules declare', () => {
    it('is something: PM’s four sources, under the module’s own switch', () => {
        expect(declared.filter((d) => d.module === 'PM').map((d) => d.name)).toEqual(['WorkItem', 'WorkItemComment', 'Page', 'PageComment']);
        expect(MODULE_KNOWLEDGE.PM).toBe(pmKnowledge);
        expect(pmKnowledge.openWith).toBe('PM_KNOWLEDGE');
    });

    it('uses no name twice, nor one of GRC’s', () => {
        const names = [...KNOWLEDGE_SOURCE_MODELS, ...declared.map((d) => d.name)];
        expect(new Set(names).size).toBe(names.length);
    });

    it('has names the vector store takes', () => {
        for (const { name } of declared) expect(name).toMatch(/^[A-Z][A-Za-z0-9]{0,63}$/);
    });

    it('finds a source by its module and name, and by nothing else', () => {
        expect(moduleKnowledgeSource('PM', 'Page').name).toBe('Page');
        for (const [module, name] of [['PM', 'PolicyVersion'], ['PM', 'page'], ['PM', ''], ['CRM', 'WorkItem']] as const) {
            expect(() => moduleKnowledgeSource(module, name)).toThrow(/declares no knowledge source/);
        }
    });
});

describe('the deployment’s switch', () => {
    const saved = process.env.PM_KNOWLEDGE;
    afterEach(() => {
        if (saved === undefined) delete process.env.PM_KNOWLEDGE;
        else process.env.PM_KNOWLEDGE = saved;
    });

    it.each([[undefined, false], ['0', false], ['true', false], ['1', true]])('PM_KNOWLEDGE=%s: open is %s', (value, open) => {
        if (value === undefined) delete process.env.PM_KNOWLEDGE;
        else process.env.PM_KNOWLEDGE = value;
        expect(moduleKnowledgeOpen('PM')).toBe(open);
    });

    it('a module that declares nothing is never open', () => {
        process.env.PM_KNOWLEDGE = '1';
        expect(moduleKnowledgeOpen('CRM')).toBe(false);
        expect(moduleKnowledgeOpen('ERP')).toBe(false);
    });
});
