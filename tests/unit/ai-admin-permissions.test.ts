/**
 * What the built-in AI_ADMIN role can do (#3699) — every key, classified.
 *
 * AI_ADMIN runs the agent register and can own and receive agents, and holds
 * NONE of the tenant-wide admin keys. The table below names the expected value
 * of every key in `PERMISSION_SCHEMA`, and the first test fails if the schema
 * and the table ever disagree about WHICH keys exist — so a key added to the
 * `PermissionSet` later fails here until somebody decides whether this role
 * holds it. That is the point: a new tenant-wide admin key must not reach
 * AI_ADMIN by a default nobody looked at, and a new agent key must not be
 * silently withheld from the role that administers agents.
 */
import { computePermissions } from '@/lib/tenant-context';
import {
    AGENT_ADMIN_KEYS,
    PERMISSION_SCHEMA,
    getPermissionsForRole,
    parsePermissionsJson,
    permissionsExceeding,
    permissionsForMembership,
    validatePermissionsJson,
    type PermissionSet,
} from '@/lib/permissions';
import { scopesToPermissions } from '@/lib/auth/api-key-auth';
import { TENANT_ROLES } from '@/lib/roles';
import { enumOrderReport } from '../helpers/prisma-enum-order';

/**
 * The expected AI_ADMIN set, written out key by key rather than derived from
 * READER's: a derivation would agree with whatever READER becomes.
 */
const EXPECTED_AI_ADMIN: { [D in keyof PermissionSet]: PermissionSet[D] } = {
    controls: { view: true, create: false, edit: false },
    evidence: { view: true, upload: false, edit: false, download: true },
    policies: { view: true, create: false, edit: false, approve: false },
    tasks: { view: true, create: false, edit: false, assign: false },
    risks: { view: true, create: false, edit: false },
    assets: { view: true, create: false, edit: false },
    vendors: { view: true, create: false, edit: false },
    // READER's coarse tier reads findings and writes none (#4535).
    findings: { view: true, create: false, edit: false },
    // Comments (#6037): AI_ADMIN is READER's set here — it neither posts nor moderates.
    comments: { create: false, moderate: false },
    tests: { view: true, create: false, execute: false },
    incidents: { view: true, manage: false },
    // The people layer is OWNER/ADMIN only (owner decision, 2026-10-29).
    personnel: { view: false, manage: false },
    // `decide` is READER's too: the usecase narrows it to the campaign's
    // assigned reviewer, so an AI admin decides only a review assigned to them.
    access_reviews: { view: true, create: false, decide: true, close: false },
    // Not READER's any more: the queue's view key is OWNER, ADMIN and AUDITOR
    // (owner decision 2026-11-15, #5695).
    identity_reconciliation: { view: false, confirm: false },
    continuity: { edit: false },
    processes: { edit: false },
    frameworks: { view: true, install: false },
    audits: { view: true, manage: false, freeze: false, share: false, workpaper_view: false, fieldwork: false },
    reports: { view: true, export: false, schedule_external: false },
    // Agent memory is about agents (Step 4, owner decisions 2026-12-20): all three.
    agent_memory: { recall: true, view: true, manage: true },
    // No role holds a restricted key (U20).
    erp: { payroll_view: false, bank_view: false, treasury_view: false, medical_view: false },
    // READER's CRM read, and no CRM write (Inflect Business P03.1a).
    crm: { view: true, leads_manage: false, accounts_manage: false, team_manage: false, import: false, forms_manage: false, deals_manage: false, quotes_approve: false, finance_review: false, mail_review: false, campaigns_manage: false, campaigns_approve: false, fulfilment: false },
    // READER's ERP books read, and no ERP write (Inflect Business P14.1a).
    erp_accounting: { view: true, records_manage: false, accounting_manage: false, accounting_approve: false, filings_manage: false },
    // READER's ERP stock read, and no stock or purchasing write (P25.1a).
    erp_inventory: { view: true, warehouse: false, purchasing: false, sales: false, approve: false, manage: false },
    // READER's own leave and team dates (Inflect Business P22), nothing of HR or payroll.
    erp_hr: { view: false, manage: false, approve: false, team_view: true, payroll_prepare: false, payroll_approve: false },
    // The PM module's keys come from a person's role in the module, never from
    // an inflect role (owner decision 802): AI_ADMIN's set holds none of them.
    pm: { view: false, export: false },
    pm_projects: { view: false, create: false, edit: false, archive: false, manage_members: false },
    pm_work_items: { view: false, create: false, edit: false, assign: false, comment: false, delete: false, delegate: false },
    pm_views: { view: false, create: false, edit: false, share: false },
    pm_cycles: { view: false, manage: false },
    pm_intake: { view: false, triage: false, manage: false },
    pm_goals: { view: false, manage: false },
    pm_time: { view: false, track: false, approve: false, rates: false },
    pm_workload: { view: false, time_off: false, manage: false },
    pm_analytics: { view: false, share: false, people: false },
    pm_pages: { view: false, create: false, edit: false, comment: false, delete: false },
    pm_checklists: { view: false, record: false, manage: false },
    pm_automations: { view: false, manage: false },
    pm_integrations: { view: false, manage: false },
    pm_admin: { view: false, manage: false, allow_files: false, public_links: false, guests: false },
    admin: {
        // ── tenant-wide: NONE ──
        view: false,
        manage: false,
        members: false,
        sso: false,
        scim: false,
        tenant_lifecycle: false,
        owner_management: false,
        compliance_dsar_view: false,
        compliance_dsar_manage: false,
        // ── agent keys: ALL ──
        agent_registry: true,
        agent_registry_view: true,
        agent_tool_exposure: true,
        agent_policy_card: true,
        agent_kill_switch: true,
        agent_external_tools: true,
        agent_harness_ingest: true,
        integrations_ingest: true,
        agent_rules_ingest: true,
        agent_probes_ingest: true,
        agent_ownership: true,
        agent_skill_review: true,
        agent_skill_author: true,
    },
};

function flatten(set: Record<string, Record<string, boolean>>): Record<string, boolean> {
    const out: Record<string, boolean> = {};
    for (const [domain, actions] of Object.entries(set)) {
        for (const [action, value] of Object.entries(actions)) out[`${domain}.${action}`] = value;
    }
    return out;
}

const schemaKeys = (): string[] =>
    Object.entries(PERMISSION_SCHEMA)
        .flatMap(([domain, actions]) => actions.map((a) => `${domain}.${a}`))
        .sort();

describe('AI_ADMIN — every PermissionSet key, classified', () => {
    it('the expected table names exactly the keys PERMISSION_SCHEMA has (a new key fails here until classified)', () => {
        expect(Object.keys(flatten(EXPECTED_AI_ADMIN)).sort()).toEqual(schemaKeys());
    });

    it('getPermissionsForRole("AI_ADMIN") is the table, key for key', () => {
        expect(flatten(getPermissionsForRole('AI_ADMIN') as never)).toEqual(
            flatten(EXPECTED_AI_ADMIN as never),
        );
    });

    it('holds every agent key, and no admin key that is not one', () => {
        const admin = getPermissionsForRole('AI_ADMIN').admin as Record<string, boolean>;
        const held = Object.keys(admin).filter((k) => admin[k]).sort();
        expect(held).toEqual([...AGENT_ADMIN_KEYS].sort());
    });

    it('AGENT_ADMIN_KEYS names only real admin keys, and every agent_* key in the schema', () => {
        for (const k of AGENT_ADMIN_KEYS) expect(PERMISSION_SCHEMA.admin).toContain(k);
        const agentNamed = PERMISSION_SCHEMA.admin.filter((k) => k.startsWith('agent_')).sort();
        // `integrations_ingest` is the one agent key not named `agent_*`: the
        // owner named it for the report it submits (the third-party
        // applications a directory has granted access to), and it is held
        // exactly as its twin `agent_harness_ingest` is — the scanner's key.
        // `agent_rules_ingest`, the third report's key, and `agent_probes_ingest`,
        // a prober's, are named `agent_*`.
        expect(agentNamed).toEqual([...AGENT_ADMIN_KEYS].filter((k) => k !== 'integrations_ingest').sort());
        expect(AGENT_ADMIN_KEYS).toContain('integrations_ingest');
    });

    it('outside the admin and agent memory domains it is exactly a READER', () => {
        const ai = getPermissionsForRole('AI_ADMIN');
        const reader = getPermissionsForRole('READER');
        const { admin: _a, agent_memory: aiMemory, ...aiRest } = ai;
        const { admin: _r, agent_memory: readerMemory, ...readerRest } = reader;
        expect(aiRest).toEqual(readerRest);
        // READER recalls and reads no memory; AI_ADMIN reads and removes them.
        expect(readerMemory).toEqual({ recall: true, view: false, manage: false });
        expect(aiMemory).toEqual({ recall: true, view: true, manage: true });
    });

    it("sits on READER's rung of the coarse ladder — no canWrite, canAdmin, canAudit or canExport", () => {
        expect(computePermissions('AI_ADMIN')).toEqual({
            canRead: true,
            canWrite: false,
            canAdmin: false,
            canAudit: false,
            canExport: false,
        });
        expect(computePermissions('AI_ADMIN')).toEqual(computePermissions('READER'));
    });
});

describe('admin.agent_ownership — who holds it by default', () => {
    it.each([
        ['OWNER', true],
        ['ADMIN', false],
        ['EDITOR', false],
        ['READER', false],
        ['AUDITOR', false],
        ['AI_ADMIN', true],
        ['EXTERNAL_AUDITOR', false],
        ['CLIENT', false],
    ] as const)('%s → %s', (role, expected) => {
        expect(getPermissionsForRole(role).admin.agent_ownership).toBe(expected);
    });

    it('the table above covers every built-in role', () => {
        // TENANT_ROLES is compile-time exhaustive over `Role`.
        expect([...TENANT_ROLES].sort()).toEqual(
            ['ADMIN', 'AI_ADMIN', 'AUDITOR', 'CLIENT', 'EDITOR', 'EXTERNAL_AUDITOR', 'OWNER', 'PROJECT_GUEST', 'READER'].sort(),
        );
    });

    it('no bearer token carries it — not `*`, not `admin:*`', () => {
        expect(scopesToPermissions(['*']).admin.agent_ownership).toBe(false);
        expect(scopesToPermissions(['admin:*']).admin.agent_ownership).toBe(false);
    });
});

describe('a custom role can express admin.agent_ownership', () => {
    const blob = (overrides: Partial<PermissionSet['admin']>) => {
        const base = getPermissionsForRole('ADMIN');
        return { ...base, admin: { ...base.admin, ...overrides } };
    };

    it('a blob carrying it validates, and parses over an ADMIN base with it on', () => {
        const json = blob({ agent_ownership: true });
        expect(validatePermissionsJson(json)).toEqual([]);
        expect(parsePermissionsJson(json, 'ADMIN').admin.agent_ownership).toBe(true);
        expect(
            permissionsForMembership({
                role: 'ADMIN',
                customRole: { permissionsJson: json, baseRole: 'ADMIN' },
            }).admin.agent_ownership,
        ).toBe(true);
    });

    it('an ADMIN cannot grant it (they do not hold it); an OWNER can', () => {
        const granted = parsePermissionsJson(blob({ agent_ownership: true }), 'ADMIN');
        expect(permissionsExceeding(granted, getPermissionsForRole('ADMIN'))).toEqual([
            'admin.agent_ownership',
        ]);
        expect(permissionsExceeding(granted, getPermissionsForRole('OWNER'))).toEqual([]);
    });

    it('an AI_ADMIN could not mint an ADMIN-shaped role: everything tenant-wide exceeds it', () => {
        const granted = parsePermissionsJson(blob({ agent_ownership: true }), 'ADMIN');
        const exceeded = permissionsExceeding(granted, getPermissionsForRole('AI_ADMIN'));
        expect(exceeded).toEqual(expect.arrayContaining(['admin.manage', 'admin.members', 'admin.view']));
        expect(exceeded).not.toContain('admin.agent_ownership');
    });
});

describe('AI_ADMIN sorts after every role with tenant authority — never as more senior than ADMIN', () => {
    // Three job actor pickers order `TenantMembership.role` ascending to find
    // the most senior member (`resolveEmissionActor`, `resolveDrillActor`,
    // the posture-summary cron). Postgres sorts an enum by ordinal, so the
    // value's position is the seniority those pickers see.
    // EXTERNAL_AUDITOR (#6041) follows it: rung 0, no tenant authority at all.
    it('is the last Role member with tenant authority, in prisma/schema AND in a freshly-migrated database', () => {
        const r = enumOrderReport();
        const declared = r.declared.find((e) => e.prismaName === 'Role');
        expect(declared?.members).toEqual(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST']);
        expect(r.reconstructed.get(declared?.physicalName ?? 'Role')).toEqual(declared?.members);
    });

    it('TENANT_ROLES is in that same declaration order', () => {
        expect([...TENANT_ROLES]).toEqual(['OWNER', 'ADMIN', 'EDITOR', 'READER', 'AUDITOR', 'AI_ADMIN', 'EXTERNAL_AUDITOR', 'CLIENT', 'PROJECT_GUEST']);
    });
});
