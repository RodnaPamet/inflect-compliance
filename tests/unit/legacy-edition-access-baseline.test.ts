/**
 * Legacy workspaces keep exactly the access they have today (Inflect Business
 * P00, the regression test for "legacy access expands silently").
 *
 * For every page and every method of every API route on disk (by template),
 * every side door and every tenant role, what the gates decide for each legacy profile (an
 * ungrouped workspace, a workspace under a Compliance organization, an audit
 * firm's workspace) is computed and compared with the archived snapshot in
 * `docs/inflect-business/legacy-access-baseline.tsv`. The decision reads the
 * side door, the edition rule (`src/lib/edition/edition.ts`) and the gates
 * that refuse outside the audit edition; how, and what it leaves out, is in
 * `tests/helpers/module-ownership.ts`.
 *
 * Every new route or method is a new row, so a route added under a root every legacy
 * workspace already reaches (a CRM report under `reports`) cannot arrive
 * unseen. Registering the CRM and ERP modules (P01, P02) must leave every
 * existing row as it is. A pull request that adds or changes a row
 * regenerates the file and says why, row by row:
 *
 *   UPDATE_LEGACY_ACCESS_BASELINE=1 npx jest tests/unit/legacy-edition-access-baseline.test.ts
 *
 * What each role reaches inside an admitted route is held by the role suites
 * (`client-edge-allowlist`, `external-auditor-edge-allowlist`,
 * `ai-admin-edge-allowlist`, `api-permission-coverage`), and the edge, the
 * context builders and the `(app)` layout are proved to apply the edition rule
 * by `edition-route-walk.test.ts`.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { REPO_ROOT } from '../helpers/repo-files';
import {
    ACCESS_BASELINE_PATH,
    LEGACY_PROFILES,
    computeLegacyBaseline,
    readArchivedBaseline,
    routePopulation,
    readOwnershipMap,
    reservedProbesOffDisk,
    serializeBaseline,
    tenantRolesInSchema,
    writeArchivedBaseline,
    type Decision,
    type ProfileName,
} from '../helpers/module-ownership';

const reserved = Object.keys(readOwnershipMap().reservedRoots);
const computed = computeLegacyBaseline(reserved, tenantRolesInSchema());
const byId = new Map(computed.rows.map((r) => [r.id, r.decisions]));

function decisionsOf(id: string): Record<ProfileName, Decision> | undefined {
    return byId.get(id);
}

describe('the computed baseline', () => {
    it('covers every surface, every side door and every role, one row per route', () => {
        const kinds = new Set(computed.rows.map((r) => r.surface));
        expect([...kinds].sort()).toEqual(['api', 'door', 'flat', 'org-api', 'org-page', 'page', 'public', 'role']);
        const routeRows = computed.rows.filter((r) => r.surface !== 'door' && r.surface !== 'role');
        const probes = reservedProbesOffDisk(reserved);
        const expected = [...routePopulation(), ...probes].reduce((n, r) => n + r.methods.length, 0);
        expect(routeRows.length).toBe(expected);
        expect(routeRows.length).toBeGreaterThan(1200);
    });

    it('no two route files share a template, and every route file exports a method', () => {
        expect(computed.duplicates).toEqual([]);
        expect(computed.methodless).toEqual([]);
    });

    it('uses every decision it defines', () => {
        const seen = new Set(computed.rows.flatMap((r) => Object.values(r.decisions)));
        expect([...seen].sort()).toEqual(['ADMIT', 'N/A', 'REFUSE', 'UNGATED']);
    });
});

describe('the archived baseline', () => {
    // Regeneration is a deliberate local act; CI never rewrites the archive.
    beforeAll(() => {
        if (process.env.UPDATE_LEGACY_ACCESS_BASELINE === '1' && !process.env.CI) writeArchivedBaseline(computed.rows);
    });

    it('equals the computed one, row for row', () => {
        const archived = readArchivedBaseline();
        const diff: string[] = [];
        for (const row of computed.rows) {
            const before = archived.get(row.id);
            const now = LEGACY_PROFILES.map((p) => row.decisions[p.name]).join(',');
            if (!before) diff.push(`+ ${row.id} ${now}`);
            else {
                const was = LEGACY_PROFILES.map((p) => before[p.name]).join(',');
                if (was !== now) diff.push(`~ ${row.id} ${was} -> ${now}`);
            }
        }
        for (const id of archived.keys()) if (!byId.has(id)) diff.push(`- ${id}`);
        // A non-empty diff: either a change widened or narrowed legacy access
        // (find out why), or it is intended — regenerate with the command in
        // this file's header and explain each row in the pull request.
        expect({ file: ACCESS_BASELINE_PATH, diff }).toEqual({ file: ACCESS_BASELINE_PATH, diff: [] });
    });

    it('is byte-for-byte what the serializer writes (no hand edits, no stray rows)', () => {
        const text = fs.readFileSync(path.join(REPO_ROOT, ACCESS_BASELINE_PATH), 'utf8');
        expect(text === serializeBaseline(computed.rows)).toBe(true);
    });
});

describe('what the baseline says about the legacy profiles', () => {
    it('an ungrouped workspace and a Compliance one reach the same workspace routes', () => {
        // Both read the Compliance edition (an absent edition reads as
        // Compliance), so this holds by construction today. It is here for
        // the day an ungrouped workspace is treated differently: that change
        // must show up as rows.
        const differ = computed.rows
            .filter((r) => !r.surface.startsWith('org-') && r.decisions.ungrouped !== r.decisions.compliance)
            .map((r) => r.id);
        expect(differ).toEqual([]);
    });

    it('an audit firm reaches nothing a Compliance workspace does not, except what only the audit edition has', () => {
        // The Client's pages and API, the Client people API, the firm's
        // client team, copying requests forward, the status-bell switch and
        // the Client role exist only in the audit edition, by their own gates
        // and writers. Anything else here is an audit firm reaching more.
        const wider = computed.rows.filter((r) => r.decisions['audit-firm'] === 'ADMIT' && r.decisions.compliance !== 'ADMIT');
        const other = wider.filter(
            (r) =>
                !/^(client|admin\/client-people)(\/|$)/.test(r.key) &&
                ![
                    'org-api:tenants/[tenantId]/team GET',
                    'org-api:tenants/[tenantId]/team POST',
                    'org-api:tenants/[tenantId]/team DELETE',
                    'api:audits/evidence-requests/copy-forward POST',
                    'api:notifications/request-status-bells PUT',
                    'role:CLIENT',
                ].includes(r.id),
        );
        expect(other.map((r) => r.id)).toEqual([]);
        expect(wider.length).toBeGreaterThan(15);
    });

    it('an ungrouped workspace has no organization console', () => {
        const orgRows = computed.rows.filter((r) => r.surface.startsWith('org-'));
        expect(orgRows.length).toBeGreaterThan(0);
        expect(orgRows.filter((r) => r.decisions.ungrouped !== 'N/A').map((r) => r.id)).toEqual([]);
    });

    it('the audit firm keeps its Client namespace, pages and API, and nobody else reaches it', () => {
        for (const id of ['page:client', 'api:client/requests GET', 'api:admin/client-people GET']) {
            expect({ id, decisions: decisionsOf(id) }).toEqual({
                id,
                decisions: { ungrouped: 'REFUSE', compliance: 'REFUSE', 'audit-firm': 'ADMIT' },
            });
        }
    });

    it('the audit firm admits only its five roles', () => {
        const admitted = computed.rows
            .filter((r) => r.surface === 'role' && r.decisions['audit-firm'] === 'ADMIT')
            .map((r) => r.key)
            .sort();
        expect(admitted).toEqual(['ADMIN', 'AUDITOR', 'CLIENT', 'EXTERNAL_AUDITOR', 'OWNER']);
    });
});

describe('the reserved CRM and ERP roots, behind the module gate (P01.1)', () => {
    // P00 archived these rows as ADMIT for Compliance and ungrouped: the
    // Compliance edition admits every tenant path, so a CRM or ERP route would
    // have reached every such workspace. The module gate is asked first, and no
    // legacy profile holds a grant, so every profile refuses them now.
    it.each(reserved)('%s: every legacy profile refuses it', (root) => {
        for (const id of [`page:${root}`, `page:${root}/[probe]`, `api:${root}/[probe] GET`, `api:${root}/[probe] POST`]) {
            expect({ id, decisions: decisionsOf(id) }).toEqual({
                id,
                decisions: { ungrouped: 'REFUSE', compliance: 'REFUSE', 'audit-firm': 'REFUSE' },
            });
        }
    });

    it('every row under a reserved root, real route or probe, refuses every legacy profile (P01.3 onward)', () => {
        // The invariant every module phase leans on: a CRM or ERP page or API
        // added later lands as rows here, and no legacy workspace reaches any
        // of them. A row that admits a legacy profile is a module route the
        // gate does not hold, whatever the pull request says about it.
        const under = computed.rows.filter((r) => !r.surface.startsWith('org-') && reserved.includes(r.key.split('/')[0]));
        expect(under.length).toBeGreaterThanOrEqual(reserved.length * 4);
        const admitting = under
            .filter((r) => LEGACY_PROFILES.some((p) => r.decisions[p.name] !== 'REFUSE'))
            .map((r) => `${r.id} ${LEGACY_PROFILES.map((p) => r.decisions[p.name]).join(',')}`);
        expect(admitting).toEqual([]);
    });

    it('the first CRM and ERP slices are on disk as their own rows (P01.3)', () => {
        for (const id of ['page:crm/accounts', 'api:crm/accounts GET', 'api:crm/access GET', 'page:erp/accounting', 'api:erp/accounting GET', 'api:erp/access GET']) {
            expect({ id, present: byId.has(id) }).toEqual({ id, present: true });
        }
    });
});

describe('the new workspace profiles (P02)', () => {
    // BLOCKED until the grant model exists (P02). Each case is in
    // docs/inflect-business/acceptance-cases.md with its rollback owner.
    it.todo('a workspace with an explicit empty grant set reaches account settings only');
    it.todo('revoking the last grant leaves the empty set, never the legacy profile');
    it.todo('CRM only: reaches CRM and Platform, refuses every GRC, Audit and ERP route');
    it.todo('ERP only: reaches ERP and Platform, refuses every GRC, Audit and CRM route');
    it.todo('Business bundle: reaches CRM, ERP and Platform, refuses every GRC and Audit route');
});
