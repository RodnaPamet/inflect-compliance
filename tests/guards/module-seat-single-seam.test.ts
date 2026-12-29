/**
 * Inflect Business P12.1c — the named module seats have one writer and one
 * access reader.
 *
 * `OrganizationModuleSeat` says which person holds a seat of a module of the
 * organization (owner decision 2026-12-19: "a named seat per person per
 * module"). A second writer would be a second way to take a seat, one that
 * skipped the organization's seat lock and its count, so two people could
 * both take the last seat. A second access reader would be a second answer to
 * "may this person use the module", which the module gate exists to give
 * once. This guard holds the shape over the source:
 *
 *   - only `src/app-layer/usecases/module-seats.ts` writes the table, through
 *     any client;
 *   - every write that can add a live seat in that file runs after the
 *     locked count (`lockAndCountLiveSeatsInTx`) in the same transaction;
 *   - the table is read by that usecase and nothing else: who is seated is the
 *     database's answer (`organization_module_seated_people`), asked by
 *     `src/lib/server/module-grants.server.ts` alone, in one place;
 *   - no raw SQL in `src/` names the table: the two functions that do are in
 *     their migrations.
 *
 * The behaviour is in `tests/integration/module-seats.test.ts`.
 */
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/module-seats.ts';
/** The module gate: the one that asks who is seated. */
const ACCESS_READER = 'src/lib/server/module-grants.server.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const DELEGATE = /\.organizationModuleSeat\.(\w+)\s*\(/g;
const WRITE_VERBS = new Set(['create', 'createMany', 'createManyAndReturn', 'update', 'updateMany', 'upsert', 'delete', 'deleteMany']);

function delegateVerbs(code: string): string[] {
    return [...code.matchAll(DELEGATE)].map((m) => m[1]);
}

const writerCode = sources.find((s) => s.rel === WRITER)?.code ?? '';

describe('the module seat table', () => {
    it('finds the writer it judges, creating and moving seats', () => {
        // The denominator: an empty population would pass every check below.
        const verbs = new Set(delegateVerbs(writerCode).filter((v) => WRITE_VERBS.has(v)));
        expect(verbs).toEqual(new Set(['create', 'updateMany']));
    });

    it('is written by the seats usecase alone', () => {
        const offenders = sources
            .filter((s) => s.rel !== WRITER && delegateVerbs(s.code).some((v) => WRITE_VERBS.has(v)))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('takes a seat only after the locked count, in the same function', () => {
        // Each function that CREATES a seat, or moves a reservation to CLAIMED,
        // counts under the lock before it writes.
        for (const name of ['reserveInviteSeatsInTx', 'claimInviteSeatsInTx', 'assignModuleSeat']) {
            const body = functionBodyOf(writerCode, name);
            expect(body).toBeTruthy();
            const countAt = body!.indexOf('lockAndCountLiveSeatsInTx(');
            const takeAt = Math.min(
                ...[body!.indexOf('organizationModuleSeat.create('), body!.indexOf("state: 'CLAIMED', userId")]
                    .filter((i) => i > -1),
            );
            expect(countAt).toBeGreaterThan(-1);
            expect(takeAt).toBeGreaterThan(countAt);
        }
    });

    it('the locked count is the SQL function, and the only raw SQL in the writer', () => {
        const body = functionBodyOf(writerCode, 'lockAndCountLiveSeatsInTx');
        expect(body).toMatch(/SELECT organization_module_seat_count\(/);
        expect([...writerCode.matchAll(/\$(queryRaw|executeRaw)(Unsafe)?\b/g)]).toHaveLength(1);
    });

    it('is read by the seats usecase alone', () => {
        const readers = sources.filter((s) => delegateVerbs(s.code).length > 0).map((s) => s.rel);
        expect(readers).toEqual([WRITER]);
    });

    it('who is seated is asked by the module gate alone, in one place', () => {
        const askers = sources.flatMap((s) => [...s.code.matchAll(/organization_module_seated_people/g)].map(() => s.rel));
        expect(askers).toEqual([ACCESS_READER]);
        const gate = sources.find((s) => s.rel === ACCESS_READER)!.code;
        expect(functionBodyOf(gate, 'seatedAmong')).toMatch(/SELECT organization_module_seated_people\(/);
    });

    it('no raw SQL in src names the table or calls the count function outside the writer', () => {
        const offenders = sources
            .filter(
                (s) =>
                    /"OrganizationModuleSeat"/.test(s.code) ||
                    (s.rel !== WRITER && /organization_module_seat_count/.test(s.code)),
            )
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });
});
