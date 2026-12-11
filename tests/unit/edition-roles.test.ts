/**
 * Infleqt Audit 1c — roles in the audit edition, as a pure rule.
 *
 * - An audit workspace holds Owner, Admin, Auditor and External auditor; an
 *   Inflect Compliance workspace holds every role.
 * - A picker narrows to that, keeping its order.
 * - The firm's names: Partner, Manager, Auditor, for the workspace and the
 *   organization roles; every other role, and every Compliance role, keeps
 *   its own key.
 * - The message catalogues hold every name in both languages, and the role
 *   catalogue's own keys are untouched.
 */
import { Role } from '@prisma/client';
import {
    AUDIT_EDITION_TENANT_ROLES,
    editionAdmitsTenantRole,
    editionTenantRoleOptions,
    orgRoleLabel,
    orgRoleLabelKey,
    tenantRoleLabel,
    tenantRoleLabelKey,
    type RoleLabelTranslator,
} from '@/lib/edition/roles';

const EN = require('../../messages/en.json') as Record<string, Record<string, unknown>>;
const BG = require('../../messages/bg.json') as Record<string, Record<string, unknown>>;

/** Every role the schema has: a new one is outside the audit edition until listed. */
const ALL_ROLES: string[] = Object.values(Role);

function translatorOver(catalogue: Record<string, unknown>): RoleLabelTranslator {
    const read = (key: string): unknown =>
        key.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), catalogue);
    const t = ((key: string) => String(read(key))) as RoleLabelTranslator;
    t.has = (key: string) => typeof read(key) === 'string';
    return t;
}

describe('which roles an audit workspace holds', () => {
    it('holds the firm roles, the External auditor and the Client, and nothing else', () => {
        const held = ALL_ROLES.filter((role) => editionAdmitsTenantRole('AUDIT', role));
        expect(held.sort()).toEqual(['ADMIN', 'AUDITOR', 'CLIENT', 'EXTERNAL_AUDITOR', 'OWNER']);
        expect([...AUDIT_EDITION_TENANT_ROLES].sort()).toEqual(held.sort());
    });

    it('refuses an unknown role: the list is an allowlist', () => {
        expect(editionAdmitsTenantRole('AUDIT', 'SOMETHING_NEW')).toBe(false);
    });

    it('holds every role in Inflect Compliance', () => {
        for (const role of ALL_ROLES) expect(editionAdmitsTenantRole('COMPLIANCE', role)).toBe(true);
    });

    it('narrows a picker in its own order', () => {
        const picker = ['ADMIN', 'EDITOR', 'AUDITOR', 'READER', 'AI_ADMIN'] as const;
        expect(editionTenantRoleOptions('AUDIT', picker)).toEqual(['ADMIN', 'AUDITOR']);
        expect(editionTenantRoleOptions('COMPLIANCE', picker)).toEqual([...picker]);
    });
});

describe('the firm’s names for its roles', () => {
    const en = { roles: translatorOver(EN.roles as Record<string, unknown>), org: translatorOver(EN.orgRoles as Record<string, unknown>) };
    const bg = { roles: translatorOver(BG.roles as Record<string, unknown>), org: translatorOver(BG.orgRoles as Record<string, unknown>) };

    it('names workspace roles Partner, Manager, Auditor in an audit firm, in both languages', () => {
        expect(['OWNER', 'ADMIN', 'AUDITOR'].map((r) => tenantRoleLabel(en.roles, 'AUDIT', r))).toEqual(['Partner', 'Manager', 'Auditor']);
        expect(['OWNER', 'ADMIN', 'AUDITOR'].map((r) => tenantRoleLabel(bg.roles, 'AUDIT', r))).toEqual(['Партньор', 'Мениджър', 'Одитор']);
    });

    it('names organization roles the same way', () => {
        expect(['ORG_OWNER', 'ORG_ADMIN', 'ORG_READER'].map((r) => orgRoleLabel(en.org, 'AUDIT', r))).toEqual(['Partner', 'Manager', 'Auditor']);
        expect(['ORG_OWNER', 'ORG_ADMIN', 'ORG_READER'].map((r) => orgRoleLabel(bg.org, 'AUDIT', r))).toEqual(['Партньор', 'Мениджър', 'Одитор']);
    });

    it('leaves every Inflect Compliance name, and the External auditor, as it was', () => {
        for (const role of ALL_ROLES) {
            expect(tenantRoleLabelKey('COMPLIANCE', role)).toBe(role);
            expect(tenantRoleLabel(en.roles, 'COMPLIANCE', role)).toBe((EN.roles as Record<string, string>)[role]);
        }
        expect(tenantRoleLabel(en.roles, 'AUDIT', 'EXTERNAL_AUDITOR')).toBe('External auditor');
        for (const role of ['ORG_OWNER', 'ORG_ADMIN', 'ORG_READER']) expect(orgRoleLabelKey('COMPLIANCE', role)).toBe(role);
    });

    it('shows a role it has no word for as stored', () => {
        expect(tenantRoleLabel(en.roles, 'AUDIT', 'SOMETHING_NEW')).toBe('SOMETHING_NEW');
    });

    it('words invitation emails the same in both languages', () => {
        for (const cat of [EN, BG]) {
            const audit = ((cat.workspaceText as Record<string, Record<string, Record<string, unknown>>>).emails.invite.roleAudit) as Record<string, string>;
            expect(Object.keys(audit).sort()).toEqual(['ADMIN', 'AUDITOR', 'ORG_ADMIN', 'ORG_OWNER', 'ORG_READER', 'OWNER']);
            expect(audit.OWNER).toBe(tenantRoleLabel(cat === EN ? en.roles : bg.roles, 'AUDIT', 'OWNER'));
        }
    });
});
