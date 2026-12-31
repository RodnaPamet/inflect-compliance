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
import { PERSONAS_READING_ONLY_DOCUMENTS, personaHasNoSubject } from '@/lib/agentic/personas/subject-source';
import { READ_TOOLS } from '@/lib/mcp/tools/registry';
import { CreateControlSchema, CreateRiskSchema } from '@/lib/schemas';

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

/**
 * What the tools do NOT return, said by every persona that would otherwise tell
 * a person something untrue. The two schemas are read here as well, so a text
 * that has stopped being true fails beside the ones that depend on it.
 */
describe('a persona says what its tools cannot show', () => {
    const naming = (tool: string) => AGENT_PERSONAS.filter((p) => (p.toolNames as readonly string[]).includes(tool));
    const withoutLine = (personas: readonly AgentPersona[], line: string) => personas.filter((p) => !p.instructions.includes(line)).map((p) => p.key);

    it('an unscored risk is stored as 3 and 3, and every persona that proposes one says that is not an assessment', () => {
        expect(CreateRiskSchema.parse({ title: 'A risk' })).toMatchObject({ impact: 3, likelihood: 3 });
        expect(naming('propose_risks').map((p) => p.key)).toEqual(['risk-analysis', 'privacy-assessment', 'ai-governance', 'third-party-risk']);
        expect(withoutLine(naming('propose_risks'), 'leave impact and likelihood out of the proposal')).toEqual([]);
        expect(withoutLine(naming('propose_risks'), "both are the product's default, not an assessment")).toEqual([]);
    });

    it('a proposed control with a description is refused, and every persona that proposes one says where its text goes', () => {
        expect(CreateControlSchema.safeParse({ name: 'A control', description: 'What it does' }).success).toBe(false);
        expect(CreateControlSchema.safeParse({ name: 'A control', objective: 'What it does', successCriteria: 'What shows it' }).success).toBe(true);
        expect(naming('propose_controls').map((p) => p.key)).toEqual(['control-drafting', 'ai-governance']);
        expect(withoutLine(naming('propose_controls'), 'A proposed control has no description field')).toEqual([]);
    });

    it('evidence a tool did not return is never called missing', () => {
        const evidence = naming('list_evidence_expiring');
        expect(evidence.map((p) => p.key)).toEqual(['evidence-collection', 'compliance-monitoring', 'audit-evidence']);
        expect(withoutLine(evidence, 'It returns only evidence with a retention date inside the window you ask for')).toEqual([]);
        expect(withoutLine(evidence.filter((p) => p.key !== 'compliance-monitoring'), 'ever call evidence missing because')).toEqual([]);
    });

    it('a persona that searches documents says what the search covers', () => {
        expect(naming('search_knowledge')).toHaveLength(6);
        expect(withoutLine(naming('search_knowledge'), 'It finds passages in approved policies, controls and saved questionnaire answers and, where they are set up, in evidence files and in the workspace\'s notes, and nowhere else.')).toEqual([]);
    });

    it('a persona that reports a control can read one', () => {
        expect(naming('propose_finding').filter((p) => !p.toolNames.includes('list_controls'))).toEqual([]);
    });

    it('every persona says how far a list goes, how to read all of it, and when it may be cut', () => {
        const limited = READ_TOOLS.filter((t) => ['list_controls', 'list_risks', 'list_findings', 'list_tasks'].includes(t.name));
        expect(limited).toHaveLength(4);
        expect(limited.filter((t) => !t.argsSchema.safeParse({ limit: 200 }).success || t.argsSchema.safeParse({ limit: 201 }).success).map((t) => t.name)).toEqual([]);
        expect(limited.filter((t) => !t.description.includes('default 50')).map((t) => t.name)).toEqual([]);
        expect(withoutLine(AGENT_PERSONAS, 'returns 50 rows unless you ask for more, and 200 at most')).toEqual([]);
        expect(withoutLine(AGENT_PERSONAS, 'every one with something missing, ask for 200.')).toEqual([]);
        expect(withoutLine(AGENT_PERSONAS, 'say the list may be cut and how many rows you read')).toEqual([]);
        expect(AGENT_PERSONAS.filter((p) => p.instructions.includes('rather than reading all of it')).map((p) => p.key)).toEqual([]);
    });

    it('a persona that reads evidence counts says they include archived and deleted records', () => {
        const counting = AGENT_PERSONAS.filter((p) => p.instructions.includes('It counts the evidence linked to each control'));
        expect(counting.map((p) => p.key)).toEqual(['evidence-collection', 'audit-evidence']);
        expect(withoutLine(counting, 'archived and deleted records included')).toEqual([]);
    });

    it('a persona that proposes says that waiting and rejected proposals are not readable', () => {
        const proposing = AGENT_PERSONAS.filter((p) => personaOutputKind(p) === 'ANSWER_AND_PROPOSALS');
        expect(proposing).toHaveLength(6);
        expect(withoutLine(proposing, 'Proposals waiting for a decision, and rejected ones, are not readable here.')).toEqual([]);
    });

    it('a persona that proposes on a schedule never proposes for a status that lasts, and checks what it proposed before', () => {
        const scheduled = AGENT_PERSONAS.filter((p) => personaOutputKind(p) === 'ANSWER_AND_PROPOSALS' && p.allowedTriggers.includes('AUTOMATION'));
        expect(scheduled.map((p) => p.key)).toEqual(['compliance-monitoring']);
        expect(withoutLine(scheduled, 'Report the controls with status NEEDS_REVIEW, and never propose a finding for that status')).toEqual([]);
        expect(withoutLine(scheduled, 'or that recall_memory says an earlier run proposed')).toEqual([]);
        expect(withoutLine(scheduled, 'that does not show there was none')).toEqual([]);
        expect(scheduled.filter((p) => p.memory.mode !== 'RECALL_AND_REMEMBER' || !p.memory.categories.includes('OUTCOME'))).toEqual([]);
    });

    it('the personas with no subject but documents say when there is nothing to review', () => {
        const listed = AGENT_PERSONAS.filter((p) => PERSONAS_READING_ONLY_DOCUMENTS.includes(p.key));
        expect(listed.map((p) => p.key)).toEqual([...PERSONAS_READING_ONLY_DOCUMENTS]);
        expect(listed.filter((p) => !p.toolNames.includes('search_knowledge'))).toEqual([]);
        expect(withoutLine(listed, 'say that there is nothing here for you to review')).toEqual([]);
        expect(personaHasNoSubject('third-party-risk', ['search_knowledge'])).toBe(true);
        expect(personaHasNoSubject('third-party-risk', [])).toBe(false);
        expect(personaHasNoSubject('risk-analysis', ['search_knowledge'])).toBe(false);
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
