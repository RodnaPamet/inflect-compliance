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
 *     each can only take away;
 *   - what the person made that would go on without them stops in the same act
 *     (`usecases/leaver-access.ts`, owner decision 2026-12-29), and is recorded.
 *     A file that ends memberships says how many acts it holds;
 *   - whoever makes one of those things is asked for their ACTIVE membership,
 *     held, before it is written, so a new way to make one asks too.
 *     Behaviour: `tests/integration/leaver-keys-and-links.test.ts`.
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

/** Files that stop what a leaver made, and in how many acts. The rest of the lists above are held by their caller, or bring somebody back. */
const STOPS: Record<string, number> = {
    [`${USECASES}access-review.ts`]: 1,
    [`${USECASES}firm-client-team.ts`]: 1, // unassigned; its other three are the caller's
    [`${USECASES}org-members.ts`]: 3, // removed; promoted over an assignment; demoted
    [`${USECASES}org-tenants.ts`]: 1,
    [`${USECASES}scim-users.ts`]: 1,
    [`${USECASES}tenant-admin.ts`]: 2, // deactivated; removed
};
const STOPPED_ELSEWHERE = [`${USECASES}org-provisioning.ts`, `${USECASES}tenant-invites.ts`];

/** What creates a row that ends with its maker's membership, and how many of the files' writes ask for the maker. */
const MAKERS: Record<string, { write: RegExp; asks: string; files: Record<string, number> }> = {
    'an API key': { write: /\btenantApiKey\s*\.\s*(?:create|upsert)/g, asks: 'lockActiveMaker', files: { [`${USECASES}api-keys.ts`]: 1 } },
    'an audit pack link': { write: /\bauditPackShare\s*\.\s*(?:create|upsert)/g, asks: 'lockActiveMaker', files: { [`${USECASES}audit-readiness/sharing.ts`]: 1 } },
    'an invitation': { write: /\btenantInvite\s*\.\s*(?:create|upsert)/g, asks: 'lockActiveMaker', files: { [`${USECASES}tenant-invites.ts`]: 5 } },
    'a peer invitation': { write: /\bpeerInvitation\s*\.\s*(?:create|upsert)/g, asks: 'lockActiveMaker', files: { [`${USECASES}peer-invitations.ts`]: 1 } },
    'a quote link': { write: /\bcrmQuoteDocumentLink\s*\.\s*(?:create|upsert)/g, asks: 'lockActiveMaker', files: { [`${USECASES}crm/quote-documents.ts`]: 1 } },
};
/** The directory's own invitation names the workspace's system user, which never leaves. */
const NOBODY_LEAVES: Record<string, number> = { [`${USECASES}tenant-invites.ts`]: 1 };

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

    it('stops what the person made, once per act, and records it', () => {
        const ending = [...Object.keys(DELETES), ...STATUS_WRITES, CALLER].filter((rel) => !STOPPED_ELSEWHERE.includes(rel));
        expect([...new Set(ending)].sort()).toEqual(Object.keys(STOPS).sort());
        const calls = (rel: string, fn: string) => codeIn(rel).match(new RegExp(`\\b${fn}\\s*\\(`, 'g'))?.length ?? 0;
        for (const [rel, acts] of Object.entries(STOPS)) {
            expect([rel, calls(rel, 'stopLeaverAccessInTx')]).toEqual([rel, acts]);
            // The removed workspace's own entry carries it; a role change records its two halves once.
            const recorded = calls(rel, 'recordStoppedAccess') + calls(rel, 'recordStoppedAccessAcross');
            const own = rel.endsWith('org-tenants.ts') ? codeIn(rel).includes('accessStopped:') : false;
            expect([rel, own ? 1 : recorded]).toEqual([rel, rel === CALLER ? 2 : acts]);
        }
    });

    it.each(Object.entries(MAKERS))('%s is made only by a member, held while it is written', (_what, { write, asks, files }) => {
        const found = [...sources]
            .map(([rel, code]) => [rel, code.match(write)?.length ?? 0] as const)
            .filter(([, count]) => count > 0);
        expect(Object.fromEntries(found)).toEqual(files);
        for (const [rel, writes] of Object.entries(files)) {
            const asked = codeIn(rel).match(new RegExp(`\\b${asks}\\s*\\(`, 'g'))?.length ?? 0;
            expect([rel, asked]).toEqual([rel, writes - (NOBODY_LEAVES[rel] ?? 0)]);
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
