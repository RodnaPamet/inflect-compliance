/**
 * CLIENT holds nothing (Infleqt Audit 2a, deploy 1 of 2, #6231).
 *
 * Rung 0 on every coarse ladder and an all-false `PermissionSet`, as
 * EXTERNAL_AUDITOR: what a Client may see is the audit firm's requests to
 * them, read through their own namespace (`/t/:slug/client`) and its own
 * context builder (`getClientCtx`), never a permission key — were it a
 * `<domain>.view` key, every route reading that key would admit a Client to
 * the firm's own working papers. And it is the enum's LAST value, because job
 * actor pickers sort `TenantMembership.role` ascending.
 */
import { TENANT_ROLES } from '@/lib/roles';
import { PERMISSION_SCHEMA, getPermissionsForRole, noPermissions } from '@/lib/permissions';
import { computePermissions, coarseRoleLevel } from '@/lib/tenant-context';
import { hasMinRole, canRead, canWrite, canAdmin, canAudit, canExport } from '@/lib/auth';
import { lowerRole } from '@/lib/agentic/agent-authority';
import { enumOrderReport } from '../helpers/prisma-enum-order';

const heldKeys = (set: unknown) =>
    Object.entries(set as Record<string, Record<string, boolean>>).flatMap(([area, actions]) =>
        Object.entries(actions)
            .filter(([, v]) => v !== false)
            .map(([a]) => `${area}.${a}`),
    );

/** The confined roles: each reaches one namespace, or the pages listed for it (a project's guest, 8.4f), and holds no key. */
const CONFINED = ['EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST'] as const;

describe('CLIENT — no permission at all', () => {
    it('holds no key of any domain, and every key of the schema is present (false)', () => {
        const set = getPermissionsForRole('CLIENT');
        expect(heldKeys(set)).toEqual([]);
        const keys = Object.entries(set).flatMap(([area, actions]) => Object.keys(actions).map((a) => `${area}.${a}`));
        const schema = Object.entries(PERMISSION_SCHEMA).flatMap(([area, actions]) => actions.map((a) => `${area}.${a}`));
        expect(keys.sort()).toEqual(schema.sort());
    });

    it('noPermissions() follows the schema, so a key added there is false here', () => {
        expect(noPermissions()).toEqual(getPermissionsForRole('CLIENT'));
    });

    it('sits on rung 0: no coarse flag, `canRead` included', () => {
        expect(coarseRoleLevel('CLIENT')).toBe(0);
        expect(computePermissions('CLIENT')).toEqual({
            canRead: false,
            canWrite: false,
            canAdmin: false,
            canAudit: false,
            canExport: false,
        });
        for (const check of [canRead, canWrite, canAdmin, canAudit, canExport]) {
            expect(check('CLIENT')).toBe(false);
        }
        expect(hasMinRole('CLIENT', 'READER')).toBe(false);
    });

    it('is never above another role on the agent-authority label ladder', () => {
        for (const r of TENANT_ROLES) {
            const lower = lowerRole('CLIENT', r);
            expect({ r, lowerIsConfined: (CONFINED as readonly string[]).includes(lower) }).toEqual({
                r,
                lowerIsConfined: true,
            });
        }
    });

    it('every role but the confined ones still reads (rung 1 or above)', () => {
        for (const r of TENANT_ROLES.filter((x) => !(CONFINED as readonly string[]).includes(x))) {
            expect({ r, canRead: computePermissions(r).canRead }).toEqual({ r, canRead: true });
        }
    });
});

describe('CLIENT sorts after every role with tenant authority', () => {
    it('is followed only by PROJECT_GUEST, in prisma/schema AND in a freshly-migrated database', () => {
        const r = enumOrderReport();
        const declared = r.declared.find((e) => e.prismaName === 'Role');
        expect(declared?.members.slice(-2)).toEqual(['CLIENT', 'PROJECT_GUEST']);
        expect(r.reconstructed.get(declared?.physicalName ?? 'Role')).toEqual(declared?.members);
    });

    it('TENANT_ROLES ends with it and PROJECT_GUEST, in declaration order', () => {
        expect(TENANT_ROLES.slice(-2)).toEqual(['CLIENT', 'PROJECT_GUEST']);
    });
});
