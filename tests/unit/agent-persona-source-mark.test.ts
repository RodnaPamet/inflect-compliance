/**
 * The persona source mark's hash (agent personas, Step 2).
 *
 * "Edited from the persona" is only as true as what the hash covers: both
 * sides of the comparison use one function, so a setting it forgot would read
 * as unedited everywhere. Every setting is varied here, and the record is
 * keyed by the fields' own type, so a new one does not compile until it is.
 */
import { personaSourceMarkFor } from '@/app-layer/usecases/agent-profiles';
import { AGENT_PERSONAS } from '@/lib/agentic/personas';
import { personaComparableHash, storedPersonaMark, type PersonaComparableFields } from '@/lib/agentic/personas/source-mark';

const BASE: PersonaComparableFields = {
    instructions: 'Answer questions about the open risks.',
    toolNames: ['list_risks', 'list_controls'],
    skillRefs: [
        { origin: 'repository', name: 'soa-authoring' },
        { origin: 'repository', name: 'evidence-sufficiency' },
    ],
    modelTier: 'balanced',
    effort: 'medium',
    maxTurns: 10,
    compactionThresholdTokens: null,
    deferredToolNames: ['propose_risks', 'propose_controls'],
    memoryMode: 'RECALL_AND_REMEMBER',
    memoryRetentionDays: 90,
    memoryCategories: ['OUTCOME', 'FACT'],
    outputKind: 'ANSWER_ONLY',
    allowedTriggers: ['TEST_RUN', 'ASK'],
    flowJson: null,
    subagentsJson: null,
};

const VARIED: { readonly [K in keyof PersonaComparableFields]: PersonaComparableFields[K] } = {
    instructions: 'Answer questions about the closed risks.',
    toolNames: ['list_risks'],
    skillRefs: [{ origin: 'tenant', name: 'soa-authoring' }],
    modelTier: 'deep',
    effort: 'high',
    maxTurns: 11,
    compactionThresholdTokens: 0,
    deferredToolNames: [],
    memoryMode: 'RECALL',
    memoryRetentionDays: 30,
    memoryCategories: ['FACT'],
    outputKind: 'ANSWER_AND_PROPOSALS',
    allowedTriggers: ['ASK'],
    flowJson: '{"nodes":[]}',
    subagentsJson: '[{"name":"reader"}]',
};

/**
 * Each persona's content hash at its version. A changed persona fails here
 * until its `version` is raised and a line for the new version replaces the
 * old one: a mark that says "version 1" must always mean one text.
 */
const PINNED: Readonly<Record<string, string>> = {
    'control-drafting@1': 'fd6b38aed391ac21a4627a1d52499ac41cd2db5bbb3e997d22af3655ce86060b',
    'evidence-collection@1': 'b67dfa157947027cfc86733ea53794e19f760bd767a5e0c8fc5e8fee801e6b6c',
    'risk-analysis@1': 'e8cfa7493c8e5be5be0089a01d26834b8697bfd7dae0611ccbb8873d94c3e957',
    'compliance-monitoring@1': 'ca9ba7d9fc59b733ae2b5af5907709ce9484040e5764927d01e932bfb06ae82e',
    'privacy-assessment@1': 'e67867e4227e70025892f3779ebbffbe0cb6204f461db82e74737db3ac7ba413',
    'ai-governance@1': 'b7fed32ca0cc7295a6eba77f1384badacb25fd26368ddee2c4d2a5adffaa47df',
    'third-party-risk@1': '9fcdb36f0ca6d6632d247ebf983dd340d4586306af1880ea694bf321496ffea4',
    'audit-evidence@1': 'e7a5229248869f91cd49dee43a5e5e3734f728d489d895a45db720391ba5b762',
};

describe('the persona comparable hash', () => {
    const base = personaComparableHash(BASE);

    it.each(Object.keys(VARIED) as (keyof PersonaComparableFields)[])('changes when %s changes', (field) => {
        expect(personaComparableHash({ ...BASE, [field]: VARIED[field] })).not.toBe(base);
    });

    it('does not depend on the order a list was written in', () => {
        const reversed: PersonaComparableFields = {
            ...BASE,
            toolNames: [...BASE.toolNames].reverse(),
            skillRefs: [...BASE.skillRefs].reverse(),
            deferredToolNames: [...BASE.deferredToolNames].reverse(),
            memoryCategories: [...BASE.memoryCategories].reverse(),
            allowedTriggers: [...BASE.allowedTriggers].reverse(),
        };
        expect(personaComparableHash(reversed)).toBe(base);
    });
});

describe('the mark of each persona in the catalogue', () => {
    it('is pinned to its version, so changed text needs a raised version', () => {
        const now = Object.fromEntries(
            AGENT_PERSONAS.map((p) => [`${p.key}@${p.version}`, personaSourceMarkFor(p.key).personaContentHash]),
        );
        expect(now).toEqual(PINNED);
    });

    it('reads as no mark when any of the three columns is missing', () => {
        const mark = { personaKey: 'risk-analysis', personaVersion: 1, personaContentHash: 'a'.repeat(64) };
        expect(storedPersonaMark(mark)).toEqual(mark);
        const partial = Object.keys(mark).map((k) => storedPersonaMark({ ...mark, [k]: null }));
        expect(partial).toEqual([null, null, null]);
    });
});
