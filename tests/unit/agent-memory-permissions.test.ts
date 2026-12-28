/**
 * The `agent_memory` permission domain (agent memory, Step 4; owner decisions
 * 2026-12-20): who holds recall, view and manage; what a custom role stored
 * before the domain existed resolves to; and what an API key's scopes carry.
 */
import { getPermissionsForRole, parsePermissionsJson, PERMISSION_SCHEMA, validatePermissionsJson } from '@/lib/permissions';
import { scopesToPermissions, VALID_SCOPES, validateScopes } from '@/lib/auth/api-key-auth';
import { TENANT_ROLES } from '@/lib/roles';
import type { Role } from '@prisma/client';

const memoryOf = (role: Role) => getPermissionsForRole(role).agent_memory;

describe('the domain', () => {
    it('is three keys: recall, view, manage', () => {
        expect(PERMISSION_SCHEMA.agent_memory).toEqual(['recall', 'view', 'manage']);
    });
});

describe('the built-in roles', () => {
    const EXPECTED: Record<Role, { recall: boolean; view: boolean; manage: boolean }> = {
        OWNER: { recall: true, view: true, manage: true },
        ADMIN: { recall: true, view: true, manage: true },
        AI_ADMIN: { recall: true, view: true, manage: true },
        // Recall only: a run they start keeps its agent's memory, and reading
        // memories is the register's. AUDITOR reads the agent inventory but not
        // memories (open with counsel).
        EDITOR: { recall: true, view: false, manage: false },
        READER: { recall: true, view: false, manage: false },
        AUDITOR: { recall: true, view: false, manage: false },
        // The confined roles hold nothing.
        EXTERNAL_AUDITOR: { recall: false, view: false, manage: false },
        CLIENT: { recall: false, view: false, manage: false },
        PROJECT_GUEST: { recall: false, view: false, manage: false },
    };

    it('every role is classified', () => {
        expect(Object.keys(EXPECTED).sort()).toEqual([...TENANT_ROLES].sort());
    });

    it.each(Object.entries(EXPECTED) as [Role, (typeof EXPECTED)[Role]][])('%s', (role, expected) => {
        expect(memoryOf(role)).toEqual(expected);
    });
});

describe('a custom role stored before the domain existed', () => {
    /** A blob as a role saved before Step 4 holds it: every domain but agent_memory. */
    function storedBefore(base: Role, adminOverrides: Record<string, boolean> = {}): Record<string, unknown> {
        const set = getPermissionsForRole(base) as unknown as Record<string, Record<string, boolean>>;
        const { agent_memory: _dropped, ...rest } = set;
        return { ...rest, admin: { ...rest.admin, ...adminOverrides } };
    }

    it('reads and removes memories exactly when it held the register key', () => {
        // ADMIN base, register key switched off: no view, no manage.
        expect(parsePermissionsJson(storedBefore('ADMIN', { agent_registry: false }), 'ADMIN').agent_memory).toEqual({
            recall: true,
            view: false,
            manage: false,
        });
        // EDITOR base, register key granted: view and manage.
        expect(parsePermissionsJson(storedBefore('EDITOR', { agent_registry: true }), 'EDITOR').agent_memory).toEqual({
            recall: true,
            view: true,
            manage: true,
        });
    });

    it('an AUDITOR-based role, which holds the inventory view key, gains nothing', () => {
        const blob = storedBefore('AUDITOR', { agent_registry_view: true });
        expect(parsePermissionsJson(blob, 'AUDITOR').agent_memory).toEqual({ recall: true, view: false, manage: false });
    });

    it('recall comes from the base role', () => {
        expect(parsePermissionsJson(storedBefore('READER'), 'READER').agent_memory.recall).toBe(true);
    });

    it('a role saved with the domain reads what it states', () => {
        const blob = { ...storedBefore('ADMIN'), agent_memory: { recall: false, view: true, manage: false } };
        expect(validatePermissionsJson(blob)).toEqual([]);
        expect(parsePermissionsJson(blob, 'ADMIN').agent_memory).toEqual({ recall: false, view: true, manage: false });
    });

    it('a new save must state the domain', () => {
        expect(validatePermissionsJson(storedBefore('ADMIN'))).toContain('Missing permission domain: "agent_memory"');
    });
});

describe('API keys', () => {
    it('agent_memory:read is the only scope of the domain', () => {
        expect(VALID_SCOPES.filter((s) => s.startsWith('agent_memory:')).sort()).toEqual(['agent_memory:*', 'agent_memory:read']);
        expect(validateScopes(['agent_memory:admin'])).toHaveLength(1);
    });

    it.each([['agent_memory:read'], ['agent_memory:*'], ['*']])('%s carries recall and nothing else', (scope) => {
        expect(scopesToPermissions([scope]).agent_memory).toEqual({ recall: true, view: false, manage: false });
    });

    it('no other scope carries any of it', () => {
        const others = VALID_SCOPES.filter((s) => s !== '*' && !s.startsWith('agent_memory:'));
        expect(scopesToPermissions(others).agent_memory).toEqual({ recall: false, view: false, manage: false });
    });
});
