/**
 * The Agent 365 reply outbox has ONE application writer (#6341, Step 6c).
 *
 * `Agent365MessageReply` is INSERTED by the two triggers of migration
 * `20261213230000_agent365_message_reply` alone (app_user holds no INSERT or
 * DELETE, revoked by name), so no writer of a message's decision or of a run's
 * status can miss a reply. The reply sweep claims and settles rows, and it is
 * the only code that does. A second writer could mark a reply SENT that was
 * never sent, or re-open one, and the row is the only record of what a person
 * in Teams was told. Raw SQL is a second path, and is checked too.
 *
 * Named for the invariant, not the step.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const SEAMS = ['src/app-layer/usecases/agent-365-message-replies.ts'];

const WRITE =
    /\bagent365MessageReply\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;
const RAW_WRITE = /\b(INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+"?Agent365MessageReply"?/i;

function codeOnly(src: string): string {
    return codeOf(src)
        .split('\n')
        .map((l) => codeOf(l))
        .join('\n');
}

describe('the Agent 365 reply outbox has one writer', () => {
    const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] });
    const code = new Map(sources.map((abs) => [repoRelative(abs), codeOnly(readFileSync(abs, 'utf8'))]));

    it('scans a real population', () => {
        expect(sources.length).toBeGreaterThan(500);
        for (const seam of SEAMS) expect([...code.keys()]).toContain(seam);
    });

    it('writes replies in the reply sweep only', () => {
        const writers = [...code.entries()].filter(([, c]) => WRITE.test(c) || RAW_WRITE.test(c)).map(([f]) => f);
        expect(writers.sort()).toEqual([...SEAMS].sort());
    });

    it('the migration takes INSERT and DELETE away from the application role by name', () => {
        const sql = readFileSync('prisma/migrations/20261213230000_agent365_message_reply/migration.sql', 'utf8');
        expect(sql).toContain('REVOKE INSERT, DELETE ON "Agent365MessageReply" FROM app_user;');
    });

    it('the detectors fire on a planted writer, and not on a read', () => {
        expect(WRITE.test('await tx . agent365MessageReply . updateMany ({ where })')).toBe(true);
        expect(RAW_WRITE.test('INSERT INTO "Agent365MessageReply" ("id")')).toBe(true);
        expect(WRITE.test('await db.agent365MessageReply.findMany({ where })')).toBe(false);
    });
});
