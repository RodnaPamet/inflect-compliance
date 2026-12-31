/**
 * `TenantModuleRole` has one writer, reached through one route (owner
 * decisions 802 and 818; `docs/inflect-business/islestone-module.md`,
 * section 5, "Writers").
 *
 * A row decides what a person may do in a role-layered module (today PM).
 * A second writer would be a second way to grant a module role, outside the
 * members key, the owner rule for the module's OWNER, the confined-role and
 * workspace-owner refusals, the conditional write and the audit row. So:
 *
 *   - only `src/app-layer/usecases/module-roles.ts` calls a write on the
 *     `tenantModuleRole` delegate (create, update, upsert, delete, and their
 *     Many forms) in `src/`;
 *   - no raw SQL in `src/` names the table, but the gates' one read
 *     (`isGateFactsRead`);
 *   - what a person sets has exactly one caller, the module-roles route, which
 *     carries a literal `requirePermission('admin.members')`;
 *   - what a directory group gives (Islestone, part 8.3b) has exactly one
 *     caller, `usecases/module-roles-from-groups.ts`, which only a Microsoft
 *     sign-in and a SCIM push reach. Both share the file's three conditional
 *     writes.
 *
 * The file's fourth write, `clearModuleRolesInTx`, only deletes: a role ends
 * with the membership (`tests/guards/ended-membership-clears-its-standing.test.ts`
 * holds what it does and who calls it). Where the membership itself is deleted
 * its rows go by the foreign key's cascade, which is the database's, not a
 * writer here. The behaviour is in `tests/integration/module-roles.test.ts`.
 */
import * as fs from 'node:fs';

import { isGateFactsRead } from '../helpers/gate-facts';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';

const WRITER = 'src/app-layer/usecases/module-roles.ts';
const FROM_GROUPS = 'src/app-layer/usecases/module-roles-from-groups.ts';
const ROUTE = 'src/app/api/t/[tenantSlug]/admin/members/[membershipId]/module-roles/route.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const WRITE_CALL = /\.tenantModuleRole\s*\.\s*(?:create|createMany|createManyAndReturn|update|updateMany|updateManyAndReturn|upsert|delete|deleteMany)\s*\(/;

describe('TenantModuleRole', () => {
    it('finds the writer it judges', () => {
        // The denominator: an empty population would pass every check below.
        const writer = sources.find((s) => s.rel === WRITER)?.code ?? '';
        expect(writer.match(new RegExp(WRITE_CALL.source, 'g'))?.length).toBe(4);
    });

    it('is written by the one writer alone', () => {
        const offenders = sources.filter((s) => s.rel !== WRITER && WRITE_CALL.test(s.code)).map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('no raw SQL in src names the table, but the gates’ one read', () => {
        const offenders = sources.filter((s) => /"TenantModuleRole"/.test(s.code) && !isGateFactsRead(s)).map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('the writer is called from the module-roles route alone, behind the members key', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bsetMembershipModuleRole\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([ROUTE]);
        const route = sources.find((s) => s.rel === ROUTE)?.code ?? '';
        expect(route).toMatch(/requirePermission<[^>]*>\(\s*'admin\.members'/);
    });

    it("a group's role is written for the one use case that decides it, which a sign-in and a SCIM push reach", () => {
        const callersOf = (name: string, except: string) =>
            sources.filter((s) => s.rel !== except && new RegExp(`\\b${name}\\b`).test(s.code)).map((s) => s.rel);
        expect(callersOf('setModuleRoleFromGroupInTx', WRITER)).toEqual([FROM_GROUPS]);
        expect(callersOf('syncModuleRoleFromGroups', FROM_GROUPS).sort()).toEqual([
            'src/app-layer/usecases/scim-groups.ts',
            'src/lib/auth/entra-module-role-sync.ts',
        ]);
        expect(callersOf('syncModuleRolesAtSignIn', 'src/lib/auth/entra-module-role-sync.ts')).toEqual(['src/auth.ts']);
    });
});
