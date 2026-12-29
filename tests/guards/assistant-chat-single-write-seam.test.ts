/**
 * A person's saved chats are written in ONE place, `AssistantChatRepository`.
 * A second writer could save for somebody whose chats are not saved, or leave
 * out what the chat covered, and it would then open for a person who lost it.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAM = 'src/app-layer/repositories/AssistantChatRepository.ts';
const WRITE = /\bassistantChat(?:Turn)?\s*\.\s*(?:create|update|upsert|delete)\w*\s*\(/;
const RAW_WRITE = /\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?AssistantChat/i;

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
    for (const planted of ['db.assistantChat.create({', 'tx . assistantChatTurn . deleteMany (', 'db.assistantChat.updateMany({']) expect(WRITE.test(planted)).toBe(true);
    expect(RAW_WRITE.test('DELETE FROM "AssistantChat" WHERE')).toBe(true);
    expect(WRITE.test('db.assistantChatTurn.findMany({')).toBe(false);
});
