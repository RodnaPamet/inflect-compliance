/**
 * What the assistant remembers about a person is written in ONE place,
 * `AssistantMemoryRepository`, which only `usecases/assistant-memory.ts` calls to
 * add one. A second writer could keep a fact that passed none of the checks, or
 * more of them than go with a question.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAM = 'src/app-layer/repositories/AssistantMemoryRepository.ts';
const WRITE = /\bassistantMemory\s*\.\s*(?:create|update|upsert|delete)\w*\s*\(/;
const RAW_WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?AssistantMemory/i;

it('nothing else writes one, by the client or by raw SQL', () => {
    const files = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
    expect(files.length).toBeGreaterThan(500);
    const writers = files.filter((file) => {
        const code = codeOf(readFileSync(file, 'utf8'));
        return WRITE.test(code) || RAW_WRITE.test(code);
    });
    expect(writers.map(repoRelative)).toEqual([SEAM]);
});

it('sees each way to write one, and no read', () => {
    for (const planted of ['db.assistantMemory.create({', 'tx . assistantMemory . deleteMany (', 'db.assistantMemory.updateMany({']) expect(WRITE.test(planted)).toBe(true);
    expect(RAW_WRITE.test('DELETE FROM "AssistantMemory" WHERE')).toBe(true);
    expect(WRITE.test('db.assistantMemory.findMany({')).toBe(false);
});

it('and one usecase alone adds or changes one through it', () => {
    const callers = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).filter((file) => /AssistantMemoryRepository\s*\.\s*(?:add|rewrite)\b/.test(codeOf(readFileSync(file, 'utf8'))));
    expect(callers.map(repoRelative)).toEqual(['src/app-layer/usecases/assistant-memory.ts']);
});
