/**
 * What was given to a membership ends with it: restricted access, a line of
 * defence and a role within a module (`src/app-layer/usecases/membership-standing.ts`).
 *
 * The behaviour of every act that ends a membership, or brings one back, is in
 * `tests/integration/owner-grants-end-with-the-membership.test.ts`. That suite
 * covers the acts that exist; this one is how a new act reaches it. So:
 *
 *   - the files that delete a membership, or write its `deactivatedAt`, are
 *     listed exactly, with what each does. A new one, or a second delete in a
 *     listed file, is a decision to make here;
 *   - each of them, or the one caller named for it, uses the shared module;
 *   - the three clear functions are called by the shared module alone, and
 *     each can only take away.
 */
import * as fs from 'node:fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const USECASES = 'src/app-layer/usecases/';
const SHARED = `${USECASES}membership-standing.ts`;

/** Files that delete a membership row, and how many deletes each holds. */
const DELETES: Record<string, number> = {
    [`${USECASES}tenant-admin.ts`]: 1, // removed on the members page
    [`${USECASES}firm-client-team.ts`]: 4, // unassigned; released; released on leaving; handed over
    [`${USECASES}org-provisioning.ts`]: 1, // the organization's fan-in
};

/** Files that write a membership's status with its `deactivatedAt`. */
const STATUS_WRITES = [
    `${USECASES}access-review.ts`, // revoked at close
    `${USECASES}org-tenants.ts`, // the workspace removed
    `${USECASES}scim-users.ts`, // the directory, both ways
    `${USECASES}tenant-admin.ts`, // deactivated on the members page
    `${USECASES}tenant-invites.ts`, // brought back by an invitation
];

/** Helpers whose one caller, `org-members.ts`, reads and records for them. */
const CALLER = `${USECASES}org-members.ts`;
const HELD_BY_CALLER: Record<string, string> = {
    deprovisionOrgAdmin: `${USECASES}org-provisioning.ts`,
    releaseFirmStaffAssignments: `${USECASES}firm-client-team.ts`,
    releaseLeaverClients: `${USECASES}firm-client-team.ts`,
    handOverLeaverClientOwnership: `${USECASES}firm-client-team.ts`,
};

const CLEARS: Record<string, { file: string; write: RegExp }> = {
    clearRestrictedAccessInTx: {
        file: `${USECASES}membership-restricted-access.ts`,
        write: /tenantMembership\.updateMany\(\{\s*where: [^;]*?data: \{ restrictedAccess: \[\] \},/,
    },
    clearLinesOfDefenceInTx: {
        file: `${USECASES}membership-line-of-defence.ts`,
        write: /tenantMembership\.updateMany\(\{\s*where: [^;]*?data: \{ lineOfDefence: null \},/,
    },
    clearModuleRolesInTx: {
        file: `${USECASES}module-roles.ts`,
        write: /tenantModuleRole\.deleteMany\(/,
    },
};

const sources = new Map(
    repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
        .map(repoRelative)
        .map((rel) => [rel, codeOf(fs.readFileSync(rel, 'utf8'))] as const),
);
const codeIn = (rel: string) => sources.get(rel) ?? '';

const DELETE = /\.tenantMembership\s*\.\s*(?:delete|deleteMany)\s*\(/g;
const WRITE = /\.tenantMembership\s*\.\s*(?:update|updateMany|upsert)\s*\(/;
const usesShared = (rel: string) => /from '\.\/membership-standing'/.test(codeIn(rel));

describe('an ended membership', () => {
    it('is deleted only where this list says', () => {
        const found = [...sources]
            .map(([rel, code]) => [rel, code.match(DELETE)?.length ?? 0] as const)
            .filter(([, count]) => count > 0);
        expect(Object.fromEntries(found)).toEqual(DELETES);
    });

    it('has its status written only where this list says', () => {
        const found = [...sources]
            .filter(([, code]) => WRITE.test(code) && /\bdeactivatedAt\b/.test(code))
            .map(([rel]) => rel);
        expect(found.sort()).toEqual([...STATUS_WRITES].sort());
    });

    it('has what was given to it read or cleared by the shared module', () => {
        const direct = [...Object.keys(DELETES), ...STATUS_WRITES, CALLER];
        expect(direct.filter((rel) => !usesShared(rel))).toEqual([`${USECASES}org-provisioning.ts`]);

        for (const [helper, file] of Object.entries(HELD_BY_CALLER)) {
            const callers = [...sources]
                .filter(([rel, code]) => rel !== file && new RegExp(`\\b${helper}\\s*\\(`).test(code))
                .map(([rel]) => rel);
            expect(callers).toEqual([CALLER]);
        }
    });

    it.each(Object.entries(CLEARS))('%s only takes away, and only the shared module calls it', (name, { file, write }) => {
        const body = functionBodyOf(codeIn(file), name);
        expect(body.match(/\.\s*(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\s*\(/g)).toHaveLength(1);
        expect(write.test(body)).toBe(true);
        const callers = [...sources].filter(([rel, code]) => rel !== file && code.includes(name)).map(([rel]) => rel);
        expect(callers).toEqual([SHARED]);
    });
});
