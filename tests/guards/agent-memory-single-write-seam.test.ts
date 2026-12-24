/**
 * An `AgentMemory` row is written in exactly ONE place (agent memory, Step 1):
 * `AgentMemoryRepository`, reached through `usecases/agent-memory.ts`.
 *
 * The usecase is where the rules live. A memory is written by the agent's own
 * run, or by a person holding `agent_memory.manage` as a starting fact
 * (D-MEM-12), and only that person deletes one. Every text is checked,
 * sanitised and digested, and every write names the agent, the card version and
 * the run or the person it came from.
 *
 * A second writer could store a memory for another agent, skip the checks, or
 * store a person's fact as one the run learned. The next run would recall it,
 * and nobody could tell where it came from. The database's trigger keeps a row from being
 * rewritten; this holds who may write at all. Raw SQL is a second path, and is
 * checked too.
 *
 * Named for the invariant, not the step.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAMS = ['src/app-layer/repositories/AgentMemoryRepository.ts'];

const WRITE_CALL =
    /\bagentMemory\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/g;
const RAW_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?AgentMemory"?(?![A-Za-z])/i;

function codeOnly(src: string): string {
    return codeOf(src)
        .split('\n')
        .map((l) => codeOf(l))
        .join('\n');
}

describe('AgentMemory has exactly one write seam', () => {
    const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });

    it('scans a real population', () => {
        expect(sources.length).toBeGreaterThan(500);
        for (const seam of SEAMS) expect(sources.map(repoRelative)).toContain(seam);
    });

    it('writes a memory in the repository only, by the client or by raw SQL', () => {
        const writers = new Set<string>();
        for (const abs of sources) {
            const code = codeOnly(readFileSync(abs, 'utf8'));
            WRITE_CALL.lastIndex = 0;
            if (WRITE_CALL.test(code) || RAW_WRITE.test(code)) writers.add(repoRelative(abs));
        }
        // Exact equality: a seam that stops writing fails too.
        expect([...writers].sort()).toEqual([...SEAMS].sort());
    });

    it('the detector fires on a planted writer, and not on a read', () => {
        for (const planted of [
            'await db.agentMemory.create({ data });',
            'await tx . agentMemory . updateMany ({ where });',
            'await db.agentMemory.deleteMany({ where });',
        ]) {
            WRITE_CALL.lastIndex = 0;
            expect(WRITE_CALL.test(planted)).toBe(true);
        }
        expect(RAW_WRITE.test('UPDATE "AgentMemory" SET "supersededAt" = now()')).toBe(true);
        expect(RAW_WRITE.test('DELETE FROM "AgentMemoryX"')).toBe(false);
        for (const benign of ['await db.agentMemory.findMany({ where });', 'await db.agentMemory.count()']) {
            WRITE_CALL.lastIndex = 0;
            expect(WRITE_CALL.test(benign)).toBe(false);
        }
    });
});
