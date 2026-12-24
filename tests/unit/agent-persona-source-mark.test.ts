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
    'control-drafting@2': '1d11755d0c36c5b8d2d22e1eb7eec34fec70a56569dbfa90bc0f52715410617d',
    'evidence-collection@2': '6f1c9080d803b7bd1cdc0c9d39fadc1cee25fca3b1448cd17832969f0b161bab',
    'risk-analysis@2': 'f1b5d54f12b7151c73649bb5a344d3a0b7fb415e0bd2ab5215cd0b759379e0c4',
    'compliance-monitoring@2': 'e604afddbbc6c9bba769b326c10d144db212d51612badc09b7217e9254b5f01c',
    'privacy-assessment@2': 'c85c138c23678de8068c99522d41ad435f5fb10c1deacbe560e9c833e581357b',
    'ai-governance@2': 'dde9a044f602329b118958ae5c546ae7c3d0a0892a2d73469cdf2c5c3c1c3d99',
    'third-party-risk@2': 'ebae5b2aecf6400cb6aeb9f7c35cf46c605722c1fe2a083432a7b36865d37e7e',
    'audit-evidence@2': 'ce9ee4479da7687f46c300110868b1a8d5a6b2ade92be0cb1e9d745637b23d22',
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
