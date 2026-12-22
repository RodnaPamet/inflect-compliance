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
    'control-drafting@1': '1f7d6ddd5264b7a4fd643fd0f3afd7e5dbd664c0949043f39550ca749b23ffe2',
    'evidence-collection@1': '83e31b6d02d96b7380192265cebfc7cd987b80bb75e7978d4bd1be7c4c1b2602',
    'risk-analysis@1': 'b2369eca0014440d2c669eeeeac5e33699dc628fa24dee7c37140ea0c1cddf00',
    'compliance-monitoring@1': '133ff3498ca40a379b6f927afaa5f2bcd2e94acf92b2c06e37fe35a874a17c22',
    'privacy-assessment@1': '063a62089bffa62290734c6279f723cd4069d345d1831b47110fd5405f6a3fbe',
    'ai-governance@1': '166a9a5bed131c402a4748797c75bba6dcc7c51334775873a8271a7aff8052f3',
    'third-party-risk@1': '76a964c5995211c67e8567a132f75967bf708decbf7ad402ba2eb419b32d2210',
    'audit-evidence@1': 'ce9305f6e646c6660549b26df1782839fd54dcbc1f7b975a279082edaabf8d45',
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
