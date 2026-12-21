/**
 * Inflect's agent persona catalogue (agent personas, Step 1).
 *
 * Every persona is a profile version the save would accept, keeps to its line
 * of the Three Lines model, and says its answers come from an AI assistant.
 * This certifies the catalogue's SHAPE; what an agent started from a persona
 * does is the evaluation and red team of Step 5.
 */
import { AUDITOR_TOOL_REMIT } from '@/lib/agentic/audit-procedure-library';
import { checkProfileMemory } from '@/lib/agentic/memory/profile-memory';
import { profileNamesNoReadTool } from '@/lib/agentic/agent-profile';
import { catalogBytes, MAX_CATALOG_BYTES } from '@/lib/agentic/flue/skills';
import { repositorySkillCatalogue } from '@/lib/agentic/flue/skills/resolve';
import { scanSkillText } from '@/lib/agentic/flue/skills/text-scan';
import { MCP_PROPOSE_TOOL_NAMES, MCP_READ_TOOL_NAMES, RECALL_MEMORY_TOOL } from '@/lib/mcp/tool-catalogue';
import { checkAgentProfileVersionInput } from '@/app-layer/usecases/agent-profiles';
import {
    AGENT_PERSONAS,
    PERSONA_DOMAINS,
    PERSONA_LINES,
    personaByKey,
    personaLineViolations,
    personaOutputKind,
    personaProfileInput,
    type AgentPersona,
} from '@/lib/agentic/personas';

const cases = AGENT_PERSONAS.map((p) => [p.key, p] as const);
const READS: ReadonlySet<string> = new Set(MCP_READ_TOOL_NAMES);
const PROPOSES: ReadonlySet<string> = new Set(MCP_PROPOSE_TOOL_NAMES);
const DISCLOSURE = 'Start each answer by saying it was prepared by an AI assistant, and that a person decides what to do with it.';

describe('the catalogue', () => {
    it('holds eight personas (an empty catalogue would pass every per-persona test)', () => {
        expect(AGENT_PERSONAS).toHaveLength(8);
    });

    it('keys are unique, kebab-case, and found by personaByKey', () => {
        const keys = AGENT_PERSONAS.map((p) => p.key);
        expect(new Set(keys).size).toBe(keys.length);
        expect(keys.filter((k) => !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(k))).toEqual([]);
        expect(keys.filter((k) => personaByKey(k)?.key !== k)).toEqual([]);
        expect(personaByKey('no-such-persona')).toBeNull();
    });

    it('covers every line and every domain', () => {
        expect(new Set(AGENT_PERSONAS.map((p) => p.line))).toEqual(new Set(PERSONA_LINES));
        expect(new Set(AGENT_PERSONAS.flatMap((p) => p.domains))).toEqual(new Set(PERSONA_DOMAINS));
    });
});

describe.each(cases)('%s', (_key, p) => {
    it('has a version, domains and a purpose', () => {
        expect(Number.isInteger(p.version) && p.version >= 1).toBe(true);
        expect(p.domains.length).toBeGreaterThan(0);
        expect(new Set(p.domains).size).toBe(p.domains.length);
        expect(p.intendedPurpose.trim().length).toBeGreaterThan(20);
        expect(p.intendedPurpose.length).toBeLessThanOrEqual(300);
    });

    it("names only Inflect's read and propose tools, recall_memory, and at least one read", () => {
        expect(new Set(p.toolNames).size).toBe(p.toolNames.length);
        const unknown = p.toolNames.filter((t) => !READS.has(t) && !PROPOSES.has(t) && t !== RECALL_MEMORY_TOOL);
        expect(unknown).toEqual([]);
        expect(profileNamesNoReadTool([...p.toolNames])).toBe(false);
    });

    it('passes the profile text scan, and names no tool it does not list', () => {
        const scan = scanSkillText({ description: '', instructions: p.instructions, declaredTools: [...p.toolNames] });
        expect([...scan.rules]).toEqual([]);
        expect([...scan.guardRules]).toEqual([]);
    });

    it('never tells the model who it is, and says the answer comes from an AI assistant', () => {
        const lower = p.instructions.toLowerCase();
        const named = ['you are', 'act as', 'pretend to be', 'roleplay', 'from now on'].filter((phrase) => lower.includes(phrase));
        expect(named).toEqual([]);
        expect(p.instructions.includes(DISCLOSURE)).toBe(true);
    });

    it('is a profile version the save accepts', () => {
        expect(() => checkAgentProfileVersionInput(personaProfileInput(p))).not.toThrow();
    });

    it('mounts only mountable skills, within the per-run budget', () => {
        const catalogue = repositorySkillCatalogue();
        expect(p.skills.filter((s) => !catalogue.has(s))).toEqual([]);
        const lines = p.skills.map((s) => catalogue.get(s)!);
        expect(catalogBytes(lines)).toBeLessThanOrEqual(MAX_CATALOG_BYTES);
    });

    it('carries memory settings in their canonical form', () => {
        const checked = checkProfileMemory(p.memory);
        expect(checked.ok).toBe(true);
        if (checked.ok) expect(checked.memory).toEqual(p.memory);
        expect(p.toolNames.includes(RECALL_MEMORY_TOOL)).toBe(p.memory.mode !== 'OFF');
    });

    it('keeps to its line', () => {
        expect(personaLineViolations(p, AUDITOR_TOOL_REMIT)).toEqual([]);
        if (p.line === 'THIRD') expect(personaOutputKind(p)).toBe('ANSWER_ONLY');
    });
});

describe('the line check catches a persona that leaves its line', () => {
    const audit = personaByKey('audit-evidence')!;

    it('reads the audit persona as third line (the cases below depend on it)', () => {
        expect(audit.line).toBe('THIRD');
    });

    it('refuses a third-line persona that proposes, reaches outside the remit, or remembers', () => {
        const strayed: AgentPersona = {
            ...audit,
            toolNames: [...audit.toolNames, 'propose_finding', RECALL_MEMORY_TOOL],
            memory: { mode: 'RECALL', retentionDays: null, categories: ['FACT'] },
        };
        expect(personaLineViolations(strayed, AUDITOR_TOOL_REMIT)).toEqual([
            'THIRD_LINE_PROPOSES:propose_finding',
            `THIRD_LINE_OUTSIDE_REMIT:${RECALL_MEMORY_TOOL}`,
            'THIRD_LINE_REMEMBERS',
        ]);
    });

    it('lets the first and second lines propose', () => {
        const drafting = personaByKey('control-drafting')!;
        expect(drafting.toolNames.some((t) => PROPOSES.has(t))).toBe(true);
        expect(personaLineViolations(drafting, AUDITOR_TOOL_REMIT)).toEqual([]);
    });
});

describe('personaProfileInput', () => {
    it('copies the persona and derives the output kind from its tools', () => {
        const p = personaByKey('compliance-monitoring')!;
        const input = personaProfileInput(p);
        expect(input.toolNames).toEqual([...p.toolNames]);
        expect(input.skillRefs).toEqual(p.skills.map((name) => ({ origin: 'repository', name })));
        expect(input.outputKind).toBe('ANSWER_AND_PROPOSALS');
        expect(personaProfileInput(personaByKey('evidence-collection')!).outputKind).toBe('ANSWER_ONLY');
    });

    it('returns copies, so an edit to the input never reaches the catalogue', () => {
        const p = personaByKey('control-drafting')!;
        const input = personaProfileInput(p);
        input.toolNames.push('list_risks');
        input.memory.categories.push('FACT');
        expect(p.toolNames.includes('list_risks' as never)).toBe(false);
        expect(p.memory.categories.includes('FACT')).toBe(false);
    });
});
