/**
 * Recall's in-process ranking (agent memory, `src/lib/agentic/memory/similarity.ts`),
 * and the closed category list held equal to the database's CHECK.
 */
import { readFileSync } from 'fs';
import * as path from 'path';

import {
    cosine,
    decodeMemoryEmbedding,
    encodeMemoryEmbedding,
    rankMemories,
    type MemoryVectorCandidate,
} from '@/lib/agentic/memory/similarity';
import {
    AGENT_MEMORY_CATEGORIES,
    AGENT_MEMORY_GUARD_VERDICTS,
    isAgentMemoryCategory,
} from '@/lib/agentic/memory/categories';

const REV = 'inflect-local/e5@384';

function candidate(id: string, vector: number[], extra: Partial<MemoryVectorCandidate> = {}): MemoryVectorCandidate {
    return { id, embeddingRevision: REV, embeddingDims: vector.length, memoryEmbedding: JSON.stringify(vector), ...extra };
}

describe('encode and decode', () => {
    it('round-trips a usable vector', () => {
        expect(decodeMemoryEmbedding(encodeMemoryEmbedding([1, -0.5, 0.25]), 3)).toEqual([1, -0.5, 0.25]);
    });

    it('refuses to encode an empty, non-finite or zero vector', () => {
        for (const bad of [[], [0, 0], [1, Number.NaN], [Number.POSITIVE_INFINITY]]) {
            expect(() => encodeMemoryEmbedding(bad)).toThrow();
        }
    });

    it('decodes nothing that is not exactly dims finite numbers', () => {
        expect(decodeMemoryEmbedding('[1,2]', 3)).toBeNull();
        expect(decodeMemoryEmbedding('[1,"2",3]', 3)).toBeNull();
        expect(decodeMemoryEmbedding('not json', 3)).toBeNull();
        expect(decodeMemoryEmbedding('{"0":1}', 1)).toBeNull();
        expect(decodeMemoryEmbedding('[0,0,0]', 3)).toBeNull();
    });
});

describe('rankMemories', () => {
    it('orders by cosine, best first, and keeps k', () => {
        const out = rankMemories([1, 0], REV, [candidate('far', [0, 1]), candidate('near', [1, 0.1]), candidate('mid', [1, 1])], 2);
        expect(out.ranked.map((r) => r.id)).toEqual(['near', 'mid']);
        expect(out.ranked[0].score).toBeCloseTo(cosine([1, 0], [1, 0.1]));
    });

    it('never scores a vector of another revision, and counts it', () => {
        const out = rankMemories([1, 0], REV, [candidate('old', [1, 0], { embeddingRevision: 'other@384' }), candidate('ok', [1, 0])], 5);
        expect(out.ranked.map((r) => r.id)).toEqual(['ok']);
        expect(out.otherRevision).toBe(1);
    });

    it('never scores a vector of the wrong length or one that will not decode, and counts it', () => {
        const out = rankMemories(
            [1, 0],
            REV,
            [candidate('long', [1, 0, 0]), { ...candidate('bad', [1, 0]), memoryEmbedding: 'garbage' }, candidate('ok', [0, 1])],
            5,
        );
        expect(out.ranked.map((r) => r.id)).toEqual(['ok']);
        expect(out.unreadable).toBe(2);
    });

    it('breaks a tie by id, so the order is stable', () => {
        const out = rankMemories([1, 0], REV, [candidate('b', [2, 0]), candidate('a', [1, 0])], 2);
        expect(out.ranked.map((r) => r.id)).toEqual(['a', 'b']);
    });

    it('refuses an unusable query and a non-positive k', () => {
        expect(() => rankMemories([0, 0], REV, [], 1)).toThrow();
        expect(() => rankMemories([1, 0], REV, [], 0)).toThrow();
    });
});

describe('the closed lists are the database’s', () => {
    const sql = readFileSync(
        path.resolve(__dirname, '../../prisma/migrations/20261220130000_agent_memory/migration.sql'),
        'utf8',
    );
    const listIn = (column: string): string[] => {
        const m = new RegExp(`"${column}" IN \\(([^)]*)\\)`).exec(sql);
        if (!m) throw new Error(`no IN list for ${column}`);
        return m[1].split(',').map((s) => s.trim().replace(/^'|'$/g, ''));
    };

    it('the categories equal the CHECK, and name no personal or health category', () => {
        expect(listIn('category')).toEqual([...AGENT_MEMORY_CATEGORIES]);
        expect(AGENT_MEMORY_CATEGORIES.some((c) => /PERSON|HEALTH|MEDICAL/i.test(c))).toBe(false);
        expect(isAgentMemoryCategory('FACT')).toBe(true);
        expect(isAgentMemoryCategory('HEALTH')).toBe(false);
    });

    it('the guard verdicts equal the CHECK, and FLAGGED is not one', () => {
        expect(listIn('guardVerdict')).toEqual([...AGENT_MEMORY_GUARD_VERDICTS]);
        expect((AGENT_MEMORY_GUARD_VERDICTS as readonly string[]).includes('FLAGGED')).toBe(false);
    });
});
