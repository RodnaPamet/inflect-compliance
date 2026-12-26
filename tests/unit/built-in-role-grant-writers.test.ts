/**
 * Who can put a built-in role in force — the CENSUS of the rule that nobody
 * hands out authority they do not hold (`policies/role-grant.policies.ts`; the
 * rule itself is `tests/unit/role-grant-policies.test.ts`, and each writer's
 * refusal against a real database is
 * `tests/integration/role-grant-authority.test.ts`).
 *
 * A built-in role comes into force when a membership's role is written, when
 * its custom role is cleared, and when an invitation, an Entra group mapping or
 * an access-review MODIFY records a role that is written later. So every
 * function in `src/` that writes `TenantMembership.role` or `.customRoleId`,
 * `TenantInvite.role`, `TenantEntraGroupMapping.role` or
 * `AccessReviewDecision.modifiedToRole` is listed here, as either ASKING the
 * rule or NOT CONCERNED by it, with the reason. A new one fails until it is one
 * or the other.
 *
 * An API key hands authority to whoever holds it, so its one creator is listed
 * beside them.
 */
import { readFileSync } from 'fs';

import { repoFiles, repoRelative } from '../helpers/repo-files';
import { allCallExpressionsOf, codeOf, functionBodyOf } from '../helpers/source-blocks';

/** `asks`: the calls in the function's body that reach the rule, in order. */
type Writer = { asks: readonly string[]; how: string } | { notConcerned: string };

const WRITERS: Readonly<Record<string, Writer>> = {
    // ── A person decides, now ──────────────────────────────────────
    'src/app-layer/usecases/tenant-admin.ts#updateTenantMemberRole': {
        asks: ['assertRoleChangeAllowedInTx'],
        how: 'the members-page role change',
    },
    'src/app-layer/usecases/tenant-admin.ts#updateTenantMemberRoleAndCustomRole': {
        asks: ['assertRoleChangeAllowedInTx', 'assertCustomRoleAssignableInTx'],
        how: 'the role and the custom role in one save, a clear included',
    },
    'src/app-layer/usecases/custom-roles.ts#deleteCustomRole': {
        asks: ['assertMayFallBackToBuiltInRole'],
        how: 'every carrier falls back to their built-in role',
    },
    'src/app-layer/usecases/tenant-invites.ts#createInviteToken': {
        asks: ['assertMayGrantBuiltInRole', 'assertMayRestoreCustomRoleInTx'],
        how: 'judged when the invitation is made; redeeming it writes what was judged',
    },
    'src/app-layer/usecases/entra-group-mappings.ts#createEntraGroupMapping': {
        asks: ['assertMayGrantBuiltInRole'],
        how: 'judged when the mapping is made; a sign-in writes what was judged',
    },
    'src/app-layer/usecases/entra-group-mappings.ts#updateEntraGroupMapping': {
        asks: ['assertMayGrantBuiltInRole'],
        how: 'a change of role, or a raised priority',
    },
    'src/app-layer/usecases/access-review.ts#submitDecision': {
        asks: ['assertModifyWithinOwnAuthorityInTx'],
        how: 'a MODIFY, judged against the person recording it',
    },
    'src/app-layer/usecases/access-review.ts#closeAccessReview': {
        asks: ['grantBeyondHolder'],
        how: 'and again against the person closing the campaign, before any row executes',
    },

    // ── Written after somebody else was asked ──────────────────────
    'src/app-layer/usecases/custom-roles.ts#writeCustomRoleInTx': {
        notConcerned: 'the write behind assignCustomRole and the combined save, both of which ask first',
    },
    'src/app-layer/usecases/tenant-invites.ts#finalizeInviteRedemption': {
        notConcerned: 'writes the role its invitation carries, judged against the sender when it was made',
    },
    'src/lib/auth/entra-group-sync.ts#syncEntraMembershipRole': {
        notConcerned: 'applies the mappings, each judged against the person who wrote it',
    },

    // ── A role that holds nothing ──────────────────────────────────
    'src/app-layer/usecases/tenant-invites.ts#writeExternalAuditorInviteInTx': {
        notConcerned: 'EXTERNAL_AUDITOR holds no permission; its reach is its own grant',
    },
    'src/app-layer/usecases/tenant-invites.ts#writeClientInviteInTx': {
        notConcerned: 'CLIENT holds no permission; its reach is its own namespace',
    },
    'src/app-layer/usecases/tenant-invites.ts#writeProjectGuestInviteInTx': {
        notConcerned: 'PROJECT_GUEST holds no permission of the workspace; its reach is a level in named projects, which the module asks the sender for',
    },

    // ── Not a member of the workspace handing out their own authority ──
    'src/app-layer/usecases/tenant-lifecycle.ts#createTenantWithOwner': {
        notConcerned: 'the platform operator, with the platform key: a new workspace and its first OWNER',
    },
    'src/app-layer/usecases/tenant-lifecycle.ts#transferTenantOwnership': {
        notConcerned: 'the platform operator, with the platform key: OWNER to the new owner, ADMIN to the old one',
    },
    'src/app-layer/usecases/org-tenants.ts#createTenantUnderOrg': {
        notConcerned: 'an organization administrator, whose authority is the organization’s: the OWNER of a new workspace',
    },
    'src/app-layer/usecases/org-provisioning.ts#provisionOrgAdminToTenants': {
        notConcerned: 'the organization’s fan-out: an organization administrator is an ADMIN of its workspaces',
    },
    'src/app-layer/usecases/org-provisioning.ts#provisionAllOrgAdminsToTenant': {
        notConcerned: 'the organization’s fan-out, into a new workspace',
    },
    'src/app-layer/usecases/firm-client-team.ts#assignStaffToClient': {
        notConcerned: 'an audit firm’s staff put on a client as AUDITOR, under the organization’s own authority',
    },
    'src/app-layer/usecases/firm-client-team.ts#handOverLeaverClientOwnership': {
        notConcerned: 'a client left without an OWNER passes to the partner removing its last one (decision 41)',
    },
    'src/app-layer/usecases/tenant-invites.ts#setScimInviteRole': {
        notConcerned:
            'a SCIM token, not a person: only among EDITOR, READER and AUDITOR (SCIM_ASSIGNABLE_ROLES), ' +
            'on an invitation still pending',
    },
    'src/app-layer/usecases/scim-users.ts#*': {
        notConcerned: 'a SCIM token, not a person: it writes EDITOR, READER and AUDITOR only (SCIM_ASSIGNABLE_ROLES)',
    },
    'src/app-layer/usecases/sso.ts#*': {
        notConcerned: 'just-in-time provisioning: READER or EDITOR, from settings only an OWNER may change',
    },
    'src/app/api/auth/register/route.ts#*': {
        notConcerned: 'self-service signup: the OWNER of the workspace it creates',
    },
    'src/app/api/staging/seed/route.ts#*': { notConcerned: 'the staging seed' },
};

const WRITE_VERBS = '(?:update|updateMany|upsert|create|createMany)';

/** `text` with the `{…}` object after each `key:` removed — a `where`, `select` or `include` is not a write. */
function withoutObjects(text: string, keys: readonly string[]): string {
    let out = text;
    for (const key of keys) {
        for (;;) {
            const m = new RegExp(`\\b${key}\\s*:\\s*\\{`).exec(out);
            if (!m) break;
            let depth = 0;
            let end = -1;
            for (let i = m.index + m[0].length - 1; i < out.length; i++) {
                if (out[i] === '{') depth++;
                else if (out[i] === '}' && --depth === 0) {
                    end = i;
                    break;
                }
            }
            if (end < 0) break;
            out = out.slice(0, m.index) + out.slice(end + 1);
        }
    }
    return out;
}

const ROLE_COLUMNS: ReadonlyArray<readonly [callee: string, column: RegExp]> = [
    [`tenantMembership\\.${WRITE_VERBS}`, /\brole\b\s*[:,}]|\bcustomRoleId\b/],
    [`tenantInvite\\.${WRITE_VERBS}`, /\brole\b\s*[:,}]/],
    [`tenantEntraGroupMapping\\.${WRITE_VERBS}`, /\brole\b\s*[:,}]/],
    // The repository method that records a verdict; its caller chooses the role.
    ['AccessReviewRepository\\.updateDecision', /\bmodifiedToRole\b/],
];

/** Whether `code` puts a built-in role in force, or records one that is written later. */
function writesABuiltInRole(code: string): boolean {
    return (
        ROLE_COLUMNS.some(([callee, column]) =>
            allCallExpressionsOf(code, callee).some((call) =>
                column.test(withoutObjects(call, ['where', 'select', 'include'])),
            ),
        ) || /(?:UPDATE|INSERT\s+INTO)\s+"Tenant(?:Membership|Invite|EntraGroupMapping)"[\s\S]{0,300}"(?:role|customRoleId)"/i.test(code)
    );
}

const srcFiles = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] }).map((abs) => ({
    rel: repoRelative(abs),
    code: codeOf(readFileSync(abs, 'utf8')),
}));

/** A file naming none of these writes no role; the calls of the others are read. */
const NAMES_A_ROLE_TABLE = /tenantMembership|tenantInvite|tenantEntraGroupMapping|updateDecision|"Tenant(?:Membership|Invite|EntraGroupMapping)"/;

/** The functions of a file that write, as `path#name`; `path#*` for a listed file taken whole, or a write in no function. */
function writersIn(rel: string, code: string): string[] {
    if (!NAMES_A_ROLE_TABLE.test(code) || !writesABuiltInRole(code)) return [];
    if (`${rel}#*` in WRITERS) return [`${rel}#*`];
    const names = [...code.matchAll(/(?:^|\n)(?:export\s+)?(?:async\s+)?function\s+(\w+)/g)].map((m) => m[1]);
    const writing = names.filter((name) => writesABuiltInRole(functionBodyOf(code, name)));
    return writing.length > 0 ? writing.map((name) => `${rel}#${name}`) : [`${rel}#*`];
}

/** Which of `names` the function calls, in the order it first calls them. */
function callsOf(site: string, names: readonly string[]): string[] {
    const [rel, name] = site.split('#');
    const body = functionBodyOf(srcFiles.find((f) => f.rel === rel)!.code, name);
    const called = [...body.matchAll(/\b(\w+)\s*\(/g)].map((m) => m[1]);
    return [...new Set(called)].filter((call) => names.includes(call));
}

describe('every writer of a built-in role asks whether its author holds it', () => {
    it('the population is real', () => {
        expect(srcFiles.length).toBeGreaterThan(1000);
    });

    it('exactly the listed functions put a built-in role in force', () => {
        const writers = srcFiles.flatMap((f) => writersIn(f.rel, f.code)).sort();
        expect(writers).toEqual(Object.keys(WRITERS).sort());
    });

    it.each(
        Object.entries(WRITERS).flatMap(([site, w]) => ('asks' in w ? [[site, w.asks] as const] : [])),
    )('%s asks', (site, asks) => {
        expect(callsOf(site, asks)).toEqual(asks);
    });

    it.each([
        ['src/app-layer/usecases/tenant-admin.ts', 'assertRoleChangeAllowedInTx', ['assertMayGrantBuiltInRole']],
        ['src/app-layer/usecases/custom-roles.ts', 'assignCustomRole', ['assertCustomRoleAssignableInTx']],
        ['src/app-layer/usecases/custom-roles.ts', 'assertCustomRoleAssignableInTx', ['assertMayFallBackToBuiltInRole']],
        ['src/app-layer/usecases/custom-roles.ts', 'assertMayFallBackToBuiltInRole', ['assertMayGrantBuiltInRole']],
        ['src/app-layer/usecases/custom-roles.ts', 'assertMayRestoreCustomRoleInTx', ['assertMayGrant']],
        ['src/app-layer/usecases/access-review.ts', 'assertModifyWithinOwnAuthorityInTx', ['assertMayGrantBuiltInRole']],
        ['src/app-layer/usecases/api-keys.ts', 'createApiKey', ['assertCreatedByAPerson', 'assertMayGrant']],
    ] as const)('%s: %s reaches the rule', (rel, name, reaches) => {
        expect(callsOf(`${rel}#${name}`, reaches)).toEqual(reaches);
    });

    it('one function creates API keys', () => {
        const creators = srcFiles
            .filter((f) => /\btenantApiKey\.(?:create|createMany|upsert)\b/.test(f.code))
            .map((f) => f.rel);
        expect(creators).toEqual(['src/app-layer/usecases/api-keys.ts']);
    });

    it('the write detector is not blind (each shape is caught; a read or another column is not)', () => {
        for (const sample of [
            'db.tenantMembership.update({ where: { id }, data: { role: input.role } })',
            'tx.tenantMembership.upsert({ where: { x }, create: { role }, update: { role, status } })',
            'db.tenantMembership.updateMany({ where: { customRoleId: id }, data: { customRoleId: null } })',
            'db.tenantInvite.upsert({ where: { x }, create: { email, role: input.role }, update: {} })',
            'db.tenantEntraGroupMapping.update({ where: { id }, data: { ...(role ? { role } : {}) } })',
            "AccessReviewRepository.updateDecision(db, ctx, id, { modifiedToRole: 'ADMIN' })",
            `UPDATE "TenantMembership" SET "role" = 'EDITOR'`,
        ]) {
            expect({ sample, caught: writesABuiltInRole(sample) }).toEqual({ sample, caught: true });
        }
        for (const sample of [
            "db.tenantMembership.updateMany({ where: { role: 'OWNER' }, data: { status: 'DEACTIVATED' } })",
            'db.tenantMembership.update({ where: { id }, data: { lineOfDefence }, select: { role: true } })',
            'db.tenantInvite.update({ where: { id }, data: { revokedAt: now } })',
        ]) {
            expect({ sample, caught: writesABuiltInRole(sample) }).toEqual({ sample, caught: false });
        }
    });
});
