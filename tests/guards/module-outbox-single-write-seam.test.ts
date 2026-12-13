/**
 * Inflect Business P02.3b (contract D16): `ModuleOutboxEvent` has two writers,
 * and each does only its part.
 *
 *   - `src/app-layer/automation/module-outbox.ts` creates an event, in the
 *     caller's transaction and only for a context holding the module, and
 *     stamps it consumed;
 *   - `src/app-layer/jobs/module-outbox-dispatch.ts` stamps it published or
 *     held back, and deletes consumed events past retention.
 *
 * A third writer could publish an event the dispatcher held back, or create
 * one outside the change's transaction, which is the loss the outbox exists to
 * prevent. Reading is open (a report may count events); writing is not. No raw
 * SQL outside the dispatcher's claim names the table.
 *
 * The behaviour is in `tests/integration/module-outbox.test.ts`.
 */
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/automation/module-outbox.ts';
const DISPATCHER = 'src/app-layer/jobs/module-outbox-dispatch.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

/** A Prisma write on the delegate, on any client or transaction. */
const WRITE = /\.moduleOutboxEvent\s*\.\s*(create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/g;

function writesOf(code: string): string[] {
    return [...code.matchAll(WRITE)].map((m) => m[1]);
}

describe('ModuleOutboxEvent', () => {
    it('finds the writers it judges', () => {
        // The denominator: an empty population would pass every check below.
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        const dispatcher = sources.find((s) => s.rel === DISPATCHER)?.code ?? '';
        expect(writesOf(writer).sort()).toEqual(['create', 'updateMany']);
        expect(writesOf(dispatcher).sort()).toEqual(['deleteMany', 'updateMany', 'updateMany']);
        expect(dispatcher).toContain('FROM "ModuleOutboxEvent"');
        expect(dispatcher).toContain('FOR UPDATE SKIP LOCKED');
    });

    it('the writer creates and stamps consumed; the dispatcher stamps published or held back, and deletes', () => {
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        expect(writer).toMatch(/data:\s*\{\s*consumedAt:/);
        expect(writer).not.toMatch(/publishedAt:\s*(?:now|new Date)/);
        expect(writer).not.toMatch(/heldBackAt:/);
        const dispatcher = sources.find((s) => s.rel === DISPATCHER)?.code ?? '';
        expect(dispatcher).not.toMatch(/consumedAt:\s*(?:now|new Date)/);
        expect(dispatcher).not.toMatch(/\.moduleOutboxEvent\s*\.\s*create\s*\(/);
    });

    it('is written by those two files alone', () => {
        const offenders = sources
            .filter((s) => s.rel !== WRITER && s.rel !== DISPATCHER && writesOf(s.code).length > 0)
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('no raw SQL in src names the table, but the dispatcher’s claim', () => {
        const offenders = sources
            .filter((s) => s.rel !== DISPATCHER && /"ModuleOutboxEvent"/.test(s.code))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('the detector sees a write however it is spelled', () => {
        expect(writesOf('await tx.moduleOutboxEvent.updateMany({})')).toEqual(['updateMany']);
        expect(writesOf('await prisma.moduleOutboxEvent\n  .deleteMany({})')).toEqual(['deleteMany']);
        expect(writesOf('await db.moduleOutboxEvent.findMany({})')).toEqual([]);
    });
});
