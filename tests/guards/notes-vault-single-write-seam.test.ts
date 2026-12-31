/**
 * The notes vault is written in exactly ONE place: `NotesVaultRepository`.
 *
 * A note is stored only after its path was checked against the folders the
 * administrator chose and its text was cleaned and scanned, and every delete of
 * a note removes its search chunks in the same transaction. A second writer
 * could store a note nobody chose, or delete one and leave its text in search.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAM = 'src/app-layer/repositories/NotesVaultRepository.ts';

const WRITE_CALL =
    /\bknowledge(?:Note|Vault)\s*\.\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?Knowledge(?:Note|Vault)"?(?![A-Za-z])/i;
const writes = (code: string): boolean => WRITE_CALL.test(code) || RAW_WRITE.test(code);

describe('the notes vault has exactly one write seam', () => {
    const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });

    it('writes a vault or a note in the repository only, by the client or by raw SQL', () => {
        expect(sources.length).toBeGreaterThan(500);
        const writers = sources.filter((abs) => writes(codeOf(readFileSync(abs, 'utf8')))).map(repoRelative);
        // Exact equality: a seam that stops writing fails too.
        expect(writers).toEqual([SEAM]);
    });

    it('the detector fires on a planted writer, and not on a read', () => {
        for (const planted of [
            'await db.knowledgeNote.createMany({ data });',
            'await tx . knowledgeVault . upsert ({ where });',
            'DELETE FROM "KnowledgeNote" WHERE',
            'UPDATE "KnowledgeVault" SET',
        ]) {
            expect(writes(planted)).toBe(true);
        }
        for (const benign of [
            'await db.knowledgeNote.findMany({ where });',
            'await db.knowledgeVault.findUnique({ where });',
            'SELECT 1 FROM "KnowledgeNote" n',
        ]) {
            expect(writes(benign)).toBe(false);
        }
    });
});
