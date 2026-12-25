/**
 * Epic 21 Phase 1 — Custom Role Permission Helpers
 *
 * Tests for validatePermissionsJson, parsePermissionsJson, and
 * backward compatibility of getPermissionsForRole.
 */
import {
    getPermissionsForRole,
    validatePermissionsJson,
    parsePermissionsJson,
    type PermissionSet,
} from '@/lib/permissions';

// ─── Helper: build a complete valid PermissionSet JSON ───

function makeValidPermissions(overrides: Partial<Record<keyof PermissionSet, Partial<Record<string, boolean>>>> = {}): PermissionSet {
    const base = getPermissionsForRole('READER');
    for (const [domain, actions] of Object.entries(overrides)) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (base as any)[domain] = {
            ...(base as Record<string, Record<string, boolean>>)[domain],
            ...actions,
        };
    }
    return base;
}

// ═══════════════════════════════════════════════════════════════
//  getPermissionsForRole — backward compatibility
// ═══════════════════════════════════════════════════════════════

describe('getPermissionsForRole', () => {
    test('ADMIN gets full permissions', () => {
        const perms = getPermissionsForRole('ADMIN');
        expect(perms.admin.manage).toBe(true);
        expect(perms.admin.members).toBe(true);
        expect(perms.controls.create).toBe(true);
        expect(perms.frameworks.install).toBe(true);
    });

    test('READER gets view-only', () => {
        const perms = getPermissionsForRole('READER');
        expect(perms.controls.view).toBe(true);
        expect(perms.controls.create).toBe(false);
        expect(perms.admin.manage).toBe(false);
    });

    test('all four roles produce valid PermissionSet shapes', () => {
        const roles = ['ADMIN', 'EDITOR', 'AUDITOR', 'READER'] as const;
        for (const role of roles) {
            const perms = getPermissionsForRole(role);
            // Every PermissionSet must have all 18 domains. Spelled out rather
            // than derived from PERMISSION_SCHEMA on purpose: derived, it would
            // compare the runtime bag against a list the same commit edits, and
            // agree with itself. A widening of the permission model has to be
            // written here too, which is what makes it a deliberate act.
            //
            // `access_reviews` is Step 5a's widening and
            // `identity_reconciliation` is Step 4b's, and this test is how both
            // deliberate acts were performed: it caught each addition in CI
            // exactly as designed, rather than letting a new domain appear in
            // the model with nothing recording that anybody chose it.
            // `findings` is #4535's (owner decision 2026-10-30); `comments` is
            // the auditor programme's step 8 (#6037, owner decisions 2026-11-30).
            // `erp` is Inflect Business P02.1c (U20, owner decision
            // 2026-12-13): payroll, bank and treasury keys no role holds.
            // `crm` is Inflect Business P03.1a: CRM's records, switched off
            // wherever the workspace does not hold CRM. The `pm` and `pm_…`
            // domains are the PM module's role layer (owner decision 802): in
            // every set, all false, their keys from a person's module role.
            // `agent_memory` is agent memory Step 4 (owner decisions 2026-12-20).
            expect(Object.keys(perms).sort()).toEqual([
                'access_reviews', 'admin', 'agent_memory', 'assets', 'audits', 'comments', 'continuity',
                'controls', 'crm', 'erp', 'erp_accounting', 'erp_hr', 'erp_inventory', 'evidence', 'findings', 'frameworks', 'identity_reconciliation',
                'incidents', 'personnel',
                'pm', 'pm_admin', 'pm_analytics', 'pm_automations', 'pm_checklists', 'pm_cycles',
                'pm_goals', 'pm_intake', 'pm_integrations', 'pm_pages', 'pm_projects', 'pm_time',
                'pm_views', 'pm_work_items', 'pm_workload',
                'policies', 'processes', 'reports', 'risks', 'tasks', 'tests',
                'vendors',
            ]);
            for (const domain of Object.keys(perms).filter((d) => d === 'pm' || d.startsWith('pm_'))) {
                const actions = perms[domain as keyof typeof perms] as Record<string, boolean>;
                expect({ role, domain, granted: Object.values(actions).some(Boolean) }).toEqual({ role, domain, granted: false });
            }
        }
    });
});

// ═══════════════════════════════════════════════════════════════
//  validatePermissionsJson
// ═══════════════════════════════════════════════════════════════

describe('validatePermissionsJson', () => {
    test('valid PermissionSet returns zero errors', () => {
        const perms = getPermissionsForRole('EDITOR');
        expect(validatePermissionsJson(perms)).toEqual([]);
    });

    test('null input returns error', () => {
        const errors = validatePermissionsJson(null);
        expect(errors).toEqual(['permissionsJson must be a non-null object']);
    });

    test('array input returns error', () => {
        const errors = validatePermissionsJson([]);
        expect(errors).toEqual(['permissionsJson must be a non-null object']);
    });

    test('string input returns error', () => {
        const errors = validatePermissionsJson('hello');
        expect(errors).toEqual(['permissionsJson must be a non-null object']);
    });

    test('missing domain is flagged', () => {
        const perms = getPermissionsForRole('READER');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const partial = { ...perms } as any;
        delete partial.admin;
        const errors = validatePermissionsJson(partial);
        expect(errors).toContain('Missing permission domain: "admin"');
    });

    test('missing action within a domain is flagged', () => {
        const perms = getPermissionsForRole('READER');
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const modified = { ...perms, controls: { view: true, create: true } } as any;
        // "edit" is missing
        const errors = validatePermissionsJson(modified);
        expect(errors).toContain('Missing action "controls.edit"');
    });

    test('non-boolean action value is flagged', () => {
        const perms = getPermissionsForRole('READER');
        const modified = {
            ...perms,
            controls: { view: 'yes', create: false, edit: false },
        };
        const errors = validatePermissionsJson(modified);
        expect(errors).toContain('"controls.view" must be boolean, got string');
    });

    test('unexpected domain is flagged', () => {
        const perms = getPermissionsForRole('READER');
        const modified = { ...perms, billing: { view: true } };
        const errors = validatePermissionsJson(modified);
        expect(errors).toContain('Unexpected permission domain: "billing"');
    });

    test('unexpected action within a domain is flagged', () => {
        const perms = getPermissionsForRole('READER');
        const modified = {
            ...perms,
            controls: { ...perms.controls, destroy: true },
        };
        const errors = validatePermissionsJson(modified);
        expect(errors).toContain('Unexpected action "controls.destroy"');
    });

    test('domain that is not an object is flagged', () => {
        const perms = getPermissionsForRole('READER');
        const modified = { ...perms, controls: 'invalid' };
        const errors = validatePermissionsJson(modified);
        expect(errors).toContain('Permission domain "controls" must be an object');
    });

    test('custom role with all permissions valid passes', () => {
        const custom = makeValidPermissions({
            controls: { create: true, edit: true },
            admin: { view: true, manage: true, members: true, sso: false, scim: false },
        });
        expect(validatePermissionsJson(custom)).toEqual([]);
    });
});

// ═══════════════════════════════════════════════════════════════
//  parsePermissionsJson
// ═══════════════════════════════════════════════════════════════

describe('parsePermissionsJson', () => {
    test('valid JSON returns exact PermissionSet', () => {
        const input = getPermissionsForRole('EDITOR');
        const result = parsePermissionsJson(input, 'READER');
        expect(result).toEqual(input);
    });

    test('null falls back to base role defaults', () => {
        const result = parsePermissionsJson(null, 'ADMIN');
        expect(result).toEqual(getPermissionsForRole('ADMIN'));
    });

    test('empty object falls back to base role for all domains', () => {
        const result = parsePermissionsJson({}, 'EDITOR');
        expect(result).toEqual(getPermissionsForRole('EDITOR'));
    });

    test('partial override merges with base role defaults', () => {
        const partial = {
            controls: { view: true, create: true, edit: true },
            // Other domains missing — should fall back to READER defaults
        };
        const result = parsePermissionsJson(partial, 'READER');
        // Override applied
        expect(result.controls.create).toBe(true);
        // Fallback preserved
        expect(result.admin).toEqual(getPermissionsForRole('READER').admin);
        expect(result.evidence).toEqual(getPermissionsForRole('READER').evidence);
    });

    test('invalid action types within a domain fall back to base role', () => {
        const input = {
            ...getPermissionsForRole('READER'),
            controls: { view: 'not-a-boolean', create: false, edit: false },
        };
        const result = parsePermissionsJson(input, 'ADMIN');
        // The invalid "view" falls back to ADMIN default (true)
        expect(result.controls.view).toBe(true);
        // The valid booleans are preserved
        expect(result.controls.create).toBe(false);
    });

    test('missing actions within a domain fall back to base role', () => {
        const input = {
            ...getPermissionsForRole('READER'),
            // "edit" is missing from controls
            controls: { view: false, create: true },
        };
        const result = parsePermissionsJson(input, 'EDITOR');
        // Present fields used
        expect(result.controls.view).toBe(false);
        expect(result.controls.create).toBe(true);
        // Missing "edit" falls back to EDITOR default (true)
        expect(result.controls.edit).toBe(true);
    });

    test('array input falls back to base role defaults', () => {
        const result = parsePermissionsJson([], 'AUDITOR');
        expect(result).toEqual(getPermissionsForRole('AUDITOR'));
    });
});
