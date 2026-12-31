/**
 * The persona source mark's hash (agent personas, Step 2).
 *
 * "Edited from the persona" is only as true as what the hash covers: both
 * sides of the comparison use one function, so a setting it forgot would read
 * as unedited everywhere. Every setting is varied here, and the record is
 * keyed by the fields' own type, so a new one does not compile until it is.
 */
import { createHash } from 'node:crypto';

import { canonicalJson } from '@/lib/canonical-json';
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
 * Everything a persona says: the settings its mark hashes, and what the picker
 * shows and an adoption files beside them (the purpose goes to the AI system
 * register). The mark itself stays the settings alone, because the rest is not
 * a version's, and would make every version read as edited.
 */
const wholePersona = (p: (typeof AGENT_PERSONAS)[number]): string =>
    createHash('sha256')
        .update(
            canonicalJson({
                mark: personaSourceMarkFor(p.key).personaContentHash,
                intendedPurpose: p.intendedPurpose,
                line: p.line,
                domains: [...p.domains],
            }),
        )
        .digest('hex');

/**
 * Each persona's whole content at its version. A changed persona fails here
 * until its `version` is raised and a line for the new version replaces the
 * old one: a mark that says "version 1" must always mean one text.
 */
const PINNED: Readonly<Record<string, string>> = {
    'control-drafting@3': '324f9f6e4993b54a9eb9a724d0287089da4b9344013dda1b74f57fe23751a0bd',
    'evidence-collection@2': '6f1c9080d803b7bd1cdc0c9d39fadc1cee25fca3b1448cd17832969f0b161bab',
    'risk-analysis@3': 'f1ccb08a85ba141dd5550322e43692ccf59efe75ea34a649e5a0dc5afd5d9b24',
    'compliance-monitoring@2': 'e604afddbbc6c9bba769b326c10d144db212d51612badc09b7217e9254b5f01c',
    'privacy-assessment@3': '9608fc6643610d6542656055527864a4bb9520d77d5c642df5451f0acdae78e2',
    'ai-governance@3': '8b2d147e394489dfe0264d70fe63c28cbe25fa4a0ee537067835b153822192f7',
    'third-party-risk@3': '3b1236f83f6b66b21e1c7641b73888cbc2f9a239aec3d1af7e228e919eeeece5',
    'audit-evidence@3': 'd35e9903c2659734ac8774f5fd6c1830f52960bb821e0e065eaae4d07fbdaf5a',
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
    it('is pinned to its version, so a changed text, setting or purpose needs a raised version', () => {
        const now = Object.fromEntries(
            AGENT_PERSONAS.map((p) => [`${p.key}@${p.version}`, wholePersona(p)]),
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
