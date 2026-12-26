/**
 * EXTERNAL_AUDITOR holds nothing (#6041, auditor step 12).
 *
 * Rung 0 on every coarse ladder and an all-false `PermissionSet`: what an
 * External auditor may read is its own grant on the request context
 * (`ctx.externalAudit`, Step 14), never a permission key — were it a
 * `<domain>.view` key, every route reading that key would admit it without
 * the grant's cycle scope. And it is the enum's LAST value, because job actor
 * pickers sort `TenantMembership.role` ascending. CLIENT (Infleqt Audit 2a,
 * #6231) was appended after it on the same terms, so it now sorts after every
 * role with tenant authority, with only the other confined role behind it.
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

describe('EXTERNAL_AUDITOR — no permission at all', () => {
    it('holds no key of any domain, and every key of the schema is present (false)', () => {
        const set = getPermissionsForRole('EXTERNAL_AUDITOR');
        expect(heldKeys(set)).toEqual([]);
        const keys = Object.entries(set).flatMap(([area, actions]) => Object.keys(actions).map((a) => `${area}.${a}`));
        const schema = Object.entries(PERMISSION_SCHEMA).flatMap(([area, actions]) => actions.map((a) => `${area}.${a}`));
        expect(keys.sort()).toEqual(schema.sort());
    });

    it('noPermissions() follows the schema, so a key added there is false here', () => {
        expect(noPermissions()).toEqual(getPermissionsForRole('EXTERNAL_AUDITOR'));
    });

    it('sits on rung 0: no coarse flag, `canRead` included', () => {
        expect(coarseRoleLevel('EXTERNAL_AUDITOR')).toBe(0);
        expect(computePermissions('EXTERNAL_AUDITOR')).toEqual({
            canRead: false,
            canWrite: false,
            canAdmin: false,
            canAudit: false,
            canExport: false,
        });
        for (const check of [canRead, canWrite, canAdmin, canAudit, canExport]) {
            expect(check('EXTERNAL_AUDITOR')).toBe(false);
        }
        expect(hasMinRole('EXTERNAL_AUDITOR', 'READER')).toBe(false);
    });

    it('is below every other role on the agent-authority label ladder', () => {
        // CLIENT and PROJECT_GUEST share rung 0; the tie keeps the first argument.
        for (const r of TENANT_ROLES) expect(lowerRole('EXTERNAL_AUDITOR', r)).toBe('EXTERNAL_AUDITOR');
    });

    it('every role but the confined ones still reads (rung 1 or above)', () => {
        for (const r of TENANT_ROLES.filter((x) => x !== 'EXTERNAL_AUDITOR' && x !== 'CLIENT' && x !== 'PROJECT_GUEST')) {
            expect({ r, canRead: computePermissions(r).canRead }).toEqual({ r, canRead: true });
        }
    });
});

describe('EXTERNAL_AUDITOR sorts after every role with tenant authority', () => {
    it('is followed only by the other confined roles, in prisma/schema AND in a freshly-migrated database', () => {
        const r = enumOrderReport();
        const declared = r.declared.find((e) => e.prismaName === 'Role');
        expect(declared?.members.slice(-3)).toEqual(['EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST']);
        expect(r.reconstructed.get(declared?.physicalName ?? 'Role')).toEqual(declared?.members);
    });

    it('TENANT_ROLES ends with the confined roles, in declaration order', () => {
        expect(TENANT_ROLES.slice(-3)).toEqual(['EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST']);
    });
});
