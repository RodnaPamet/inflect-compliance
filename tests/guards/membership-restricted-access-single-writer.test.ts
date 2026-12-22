/**
 * Inflect Business P02.1c (U20): `TenantMembership.restrictedAccess` has one
 * writer, and that writer is reached through one route.
 *
 * The column grants a person payroll, bank or treasury data, which no role
 * carries: not OWNER, not ADMIN, not a custom role. A second writer would be
 * a second way to grant that access, outside the OWNER-only rule, the
 * conditional write and the audit row the one writer holds. So:
 *
 *   - only `src/app-layer/usecases/membership-restricted-access.ts` gives the
 *     column a value in code (`restrictedAccess: true` is a select, which any
 *     reader may make);
 *   - no raw SQL in `src/` names the column;
 *   - the writer's command has exactly one caller, the restricted-access
 *     route, which carries a literal `requirePermission('admin.owner_management')`.
 *
 * The file's second write, `clearRestrictedAccessInTx`, can only empty the
 * column: what was given ends with the membership
 * (`tests/guards/ended-membership-clears-its-standing.test.ts` holds what it
 * writes and who calls it).
 *
 * The behaviour is in `tests/integration/membership-restricted-access.test.ts`.
 */
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/membership-restricted-access.ts';
const ROUTE = 'src/app/api/t/[tenantSlug]/admin/members/[membershipId]/restricted-access/route.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

function isClientComponent(code: string): boolean {
    return /^\s*['"]use client['"]/.test(code);
}

/** `restrictedAccess:` followed by anything but `true` (a select) or a type. */
const VALUE_GIVEN = /\brestrictedAccess\s*:(?!\s*true\b)(?!\s*(?:readonly\s+)?(?:string|RestrictedPermissionKey)\b)/;

describe('TenantMembership.restrictedAccess', () => {
    it('finds the writer it judges', () => {
        // The denominator: an empty population would pass every check below.
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        expect(writer).toMatch(/\.tenantMembership\.updateMany\s*\(/);
        expect(VALUE_GIVEN.test(writer)).toBe(true);
    });

    it('is given a value by the one writer alone', () => {
        // A Prisma write or filter names the column with a value after the
        // key; a select names it with `true`, and a type annotation with its
        // type. A client component holds the column as row state, and is
        // allowed to: it cannot reach the database.
        const offenders = sources
            .filter((s) => s.rel !== WRITER && !isClientComponent(s.code) && VALUE_GIVEN.test(s.code))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('no raw SQL in src names the column', () => {
        const offenders = sources.filter((s) => /"restrictedAccess"/.test(s.code)).map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('the writer is called from the restricted-access route alone, behind the owner key', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bsetMembershipRestrictedAccess\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([ROUTE]);
        const route = sources.find((s) => s.rel === ROUTE)?.code ?? '';
        expect(route).toMatch(/requirePermission<[^>]*>\(\s*'admin\.owner_management'/);
    });
});
