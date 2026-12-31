/**
 * The RESTRICTED keys (Inflect Business P02.1c; U20, owner decision
 * 2026-12-13): payroll, bank and treasury data, which no role carries, OWNER
 * and ADMIN included. A custom role cannot carry one either way round (refused
 * on save, ignored on read), and only an OWNER's grant on the membership,
 * laid over the role's set, gives one.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Role } from '@prisma/client';

import {
    getPermissionsForRole,
    isRestrictedPermission,
    noPermissions,
    parsePermissionsJson,
    PERMISSION_SCHEMA,
    permissionsForMembership,
    RESTRICTED_PERMISSION_KEYS,
    validatePermissionsJson,
    withRestrictedAccess,
    type PermissionSet,
} from '@/lib/permissions';

const ROOT = path.join(__dirname, '../..');
const NONE = { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false };
const restrictedOf = (set: PermissionSet) =>
    RESTRICTED_PERMISSION_KEYS.filter((k) => {
        const [domain, action] = k.split('.');
        return (set as unknown as Record<string, Record<string, boolean>>)[domain]?.[action] === true;
    });

/** A complete blob a request would save, with `erp` replaced. */
function blob(base: Role, erp: Record<string, boolean>): Record<string, Record<string, boolean>> {
    return { ...(getPermissionsForRole(base) as unknown as Record<string, Record<string, boolean>>), erp };
}

describe('the restricted keys', () => {
    it('are the whole erp domain, and the domain is in the schema', () => {
        expect(PERMISSION_SCHEMA.erp.map((a) => `erp.${a}`)).toEqual([...RESTRICTED_PERMISSION_KEYS]);
        for (const key of RESTRICTED_PERMISSION_KEYS) {
            const [domain, action] = key.split('.');
            expect(isRestrictedPermission(domain, action)).toBe(true);
        }
        expect(isRestrictedPermission('admin', 'manage')).toBe(false);
    });

    it('are the keys the database CHECK admits, no more and no fewer', () => {
        const dir = path.join(ROOT, 'prisma/migrations');
        const migration = fs
            .readdirSync(dir)
            .sort()
            .map((d) => path.join(dir, d, 'migration.sql'))
            .filter((f) => fs.existsSync(f))
            .map((f) => fs.readFileSync(f, 'utf8'))
            // The latest migration to write the CHECK is the one in force.
            .findLast((sql) => sql.includes('TenantMembership_restricted_access_known'));
        expect(migration).toBeDefined();
        const listed = /"restrictedAccess" <@ ARRAY\[([^\]]*)\]/.exec(migration as string)?.[1] ?? '';
        expect(listed.split(',').map((s) => s.trim().replace(/'/g, ''))).toEqual([...RESTRICTED_PERMISSION_KEYS]);
    });

    it.each(Object.values(Role) as Role[])('%s holds none of them', (role) => {
        expect(getPermissionsForRole(role).erp).toEqual(NONE);
    });

    it('OWNER and ADMIN state them false in getPermissionsForRole, as U20 asks', () => {
        const source = fs.readFileSync(path.join(ROOT, 'src/lib/permissions.ts'), 'utf8');
        for (const role of ['OWNER', 'ADMIN']) {
            const start = source.indexOf(`case '${role}':`);
            const end = source.indexOf('case ', start + 10);
            expect(source.slice(start, end)).toContain('erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false }');
        }
        expect(noPermissions().erp).toEqual(NONE);
    });
});

describe('a custom role never carries one', () => {
    it('validatePermissionsJson refuses a blob stating one true, and admits it false', () => {
        expect(validatePermissionsJson(blob(Role.ADMIN, NONE))).toEqual([]);
        for (const key of RESTRICTED_PERMISSION_KEYS) {
            const action = key.split('.')[1];
            expect(validatePermissionsJson(blob(Role.ADMIN, { ...NONE, [action]: true }))).toEqual([
                `"${key}" is granted to a person by an owner, never by a role`,
            ]);
        }
    });

    it.each([Role.ADMIN, Role.EDITOR, Role.READER, Role.AUDITOR])(
        'parsePermissionsJson reads them false on a %s base, whatever the blob says',
        (base) => {
            expect(parsePermissionsJson(blob(base, { payroll_view: true, bank_view: true, treasury_view: true, medical_view: true }), base).erp).toEqual(NONE);
            // A role saved before the domain existed takes the base's false.
            const { erp: _omitted, ...before } = blob(base, NONE);
            void _omitted;
            expect(parsePermissionsJson(before, base).erp).toEqual(NONE);
            expect(parsePermissionsJson('not an object', base).erp).toEqual(NONE);
        },
    );
});

describe('an OWNER grant on the membership gives one', () => {
    it('withRestrictedAccess switches on the named restricted keys and nothing else', () => {
        const editor = getPermissionsForRole(Role.EDITOR);
        const granted = withRestrictedAccess(editor, ['erp.bank_view', 'admin.manage', 'erp.unknown', 'erp']);
        expect(granted.erp).toEqual({ ...NONE, bank_view: true });
        expect({ ...granted, erp: null }).toEqual({ ...editor, erp: null });
        expect(editor.erp).toEqual(NONE); // the input is not mutated
        expect(withRestrictedAccess(editor, null)).toBe(editor);
        expect(withRestrictedAccess(editor, [])).toBe(editor);
    });

    it('permissionsForMembership lays the grant over a built-in role and over a custom role', () => {
        expect(restrictedOf(permissionsForMembership({ role: Role.OWNER, customRole: null }))).toEqual([]);
        expect(
            restrictedOf(
                permissionsForMembership({ role: Role.OWNER, customRole: null, restrictedAccess: ['erp.payroll_view'] }),
            ),
        ).toEqual(['erp.payroll_view']);
        const customRole = { baseRole: Role.ADMIN, permissionsJson: blob(Role.ADMIN, { ...NONE, treasury_view: true, medical_view: true }) };
        expect(restrictedOf(permissionsForMembership({ role: Role.ADMIN, customRole }))).toEqual([]);
        expect(
            restrictedOf(permissionsForMembership({ role: Role.ADMIN, customRole, restrictedAccess: ['erp.treasury_view'] })),
        ).toEqual(['erp.treasury_view']);
    });
});
