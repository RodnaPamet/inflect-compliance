/**
 * No foreign key crosses a module line it should not (Inflect Business).
 *
 * WHY THIS EXISTS
 * ───────────────
 * "Either can run alone": a CRM-only and an ERP-only workspace are both
 * products, and P27 has to prove the two modules disconnect safely. A foreign
 * key is the one coupling no import rule or data guard sees, because the
 * database enforces it on every write and every delete whatever the code
 * says. A required key from a CRM table to an ERP table means CRM cannot write
 * without ERP's rows ("do not require another module's keys for local
 * writes"); a cascading key from a GRC table into an ERP table means a GRC
 * deletion silently deletes ERP records, some of which are statutory (U21).
 *
 * So, for every foreign-key-holding relation in the live Prisma schema, with
 * owners from `docs/inflect-business/ownership-map.json`:
 *
 *   - a CRM or ERP model points at its own module, at PLATFORM, or at a GRC or
 *     Audit model the map SHARES with it, never with `onDelete: Cascade`;
 *   - CRM and ERP never point at each other;
 *   - no GRC, Audit or Platform model points at a CRM or ERP model.
 *
 * Only the side that holds the key is read; the back-relation list Prisma
 * requires on `Tenant` and friends is the inverse, not a key. Relations among
 * GRC, Audit and Platform models are as they were and are not judged here.
 *
 * Today CRM and ERP own no model; the fixtures prove the rules bite.
 */
import { parseSchemaModels } from '../helpers/prisma-schema-models';
import { judgeRelations, modelOwnership, type ModelOwnership, type RelationGrants } from '../helpers/module-boundaries';

/** A foreign key allowed across a module line by decision: `Model.field` → reason. Empty until one is decided. */
const RELATION_GRANTS: RelationGrants = {};

const models = parseSchemaModels();
const ownership = modelOwnership();

describe('the population is real', () => {
    it('reads every model and its foreign keys, and every model has an owner', () => {
        expect(models.length).toBeGreaterThan(250);
        expect(models.reduce((n, m) => n + m.relations.length, 0)).toBeGreaterThan(500);
        expect(models.filter((m) => !ownership.has(m.name)).map((m) => m.name)).toEqual([]);
    });
});

describe('the live schema', () => {
    it('holds no foreign key across a module line against the rules', () => {
        expect(judgeRelations(models, ownership, RELATION_GRANTS)).toEqual([]);
    });

    it('every grant names a relation that exists and crosses a module line (no stale entries)', () => {
        const stale = Object.entries(RELATION_GRANTS).filter(([key, reason]) => {
            const [model, field] = key.split('.');
            const rel = models.find((m) => m.name === model)?.relations.find((r) => r.field === field);
            if (rel === undefined || reason.trim().length < 10) return true;
            return ownership.get(model)?.owner === ownership.get(rel.target)?.owner;
        });
        expect(stale).toEqual([]);
    });
});

describe('a module may key to the agent engine (owner decision 831)', () => {
    const ENGINE_MODELS = [
        'WorkflowRun', 'WorkflowStep', 'WorkflowRunDeferral', 'WorkflowRunCheckpoint',
        'AgentProposal', 'AgentProposalApproval', 'AgentProposalSampleAudit',
        'KnowledgeChunk', 'KnowledgeChunkEmbedding',
    ];
    const rel = (field: string, target: string, onDelete: string | null = null) => ({ field, target, onDelete });

    it("the engine's run, step, proposal and knowledge models are Platform's in the live map", () => {
        expect(ENGINE_MODELS.filter((m) => ownership.get(m)?.owner !== 'PLATFORM')).toEqual([]);
    });

    it('so a PM model may point at them, and still not at the agent register, which stays GRC’s', () => {
        const owners = new Map(ownership);
        owners.set('PmFixtureItem', { owner: 'PM', shared: [] });
        const engine = ENGINE_MODELS.map((m) => rel(m.toLowerCase(), m, 'SetNull'));
        expect(judgeRelations([{ name: 'PmFixtureItem', relations: engine }], owners)).toEqual([]);
        expect(ownership.get('RegisteredAgent')?.owner).toBe('GRC');
        expect(judgeRelations([{ name: 'PmFixtureItem', relations: [rel('agent', 'RegisteredAgent')] }], owners)).toHaveLength(1);
    });
});

describe('the rules bite (fixtures)', () => {
    const owners = new Map<string, ModelOwnership>([
        ['Lead', { owner: 'CRM', shared: [] }],
        ['Deal', { owner: 'CRM', shared: [] }],
        ['JournalEntry', { owner: 'ERP', shared: [] }],
        ['Vendor', { owner: 'GRC', shared: ['ERP'] }],
        ['Risk', { owner: 'GRC', shared: [] }],
        ['Tenant', { owner: 'PLATFORM', shared: [] }],
        ['Notification', { owner: 'PLATFORM', shared: [] }],
    ]);
    const rel = (field: string, target: string, onDelete: string | null = null) => ({ field, target, onDelete });

    it('a module points at itself and at Platform', () => {
        expect(judgeRelations([{ name: 'Deal', relations: [rel('lead', 'Lead', 'Cascade'), rel('tenant', 'Tenant', 'Cascade')] }], owners)).toEqual([]);
    });

    it('a module points at a GRC model shared with it, never cascading', () => {
        expect(judgeRelations([{ name: 'JournalEntry', relations: [rel('vendor', 'Vendor', 'Restrict')] }], owners)).toEqual([]);
        expect(judgeRelations([{ name: 'JournalEntry', relations: [rel('vendor', 'Vendor', 'Cascade')] }], owners)).toHaveLength(1);
    });

    it('a module points at no GRC model that is not shared with it', () => {
        expect(judgeRelations([{ name: 'Lead', relations: [rel('vendor', 'Vendor'), rel('risk', 'Risk')] }], owners)).toHaveLength(2);
    });

    it('CRM and ERP never point at each other, in either direction', () => {
        expect(judgeRelations([{ name: 'Deal', relations: [rel('journal', 'JournalEntry')] }], owners)).toHaveLength(1);
        expect(judgeRelations([{ name: 'JournalEntry', relations: [rel('deal', 'Deal', 'SetNull')] }], owners)).toHaveLength(1);
    });

    it('legacy models point at no CRM or ERP model, Platform included', () => {
        expect(judgeRelations([{ name: 'Risk', relations: [rel('lead', 'Lead')] }], owners)).toHaveLength(1);
        expect(judgeRelations([{ name: 'Notification', relations: [rel('entry', 'JournalEntry')] }], owners)).toHaveLength(1);
        expect(judgeRelations([{ name: 'Risk', relations: [rel('tenant', 'Tenant')] }], owners)).toEqual([]);
    });

    it('a grant admits exactly the relation it names', () => {
        const grants = { 'Deal.journal': 'a fixture grant, for the test' };
        expect(judgeRelations([{ name: 'Deal', relations: [rel('journal', 'JournalEntry'), rel('other', 'JournalEntry')] }], owners, grants)).toHaveLength(1);
    });
});
