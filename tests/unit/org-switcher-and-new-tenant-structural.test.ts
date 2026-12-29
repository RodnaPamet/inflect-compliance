/**
 * Epic O-4 — structural contract for the org sidebar header + new-tenant form.
 *
 * Locks:
 *   - The org sidebar header mounts the module switcher (P01.4), and the
 *     workspace switcher it replaced stays the top bar's alone.
 *   - New-tenant page exists, gates on canManageTenants, posts to
 *     /api/org/{slug}/tenants, and includes a framework picker.
 *   - Form validation tightens the slug to the API contract regex
 *     before sending — fast feedback without a round-trip.
 */
import * as fs from 'fs';
import * as path from 'path';

// #2246 Class A — `codeOf` masks comments at the READ SEAM, so a guard can no
// longer be satisfied by a COMMENT naming the thing its assertion is about.
//
// LANGUAGE SPLIT. One seam here carries two things. TypeScript-alikes go
// through `read` and are masked. The JSON fixtures go through `readRaw` and
// are NOT: a JSON read is PARSED as data, never matched as text, so masking it
// would only corrupt the parse — `codeOf` lexes TypeScript and a catalogue is
// not that language.
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const readRaw = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');
const read = (rel: string) => codeOf(readRaw(rel));
const exists = (rel: string) => fs.existsSync(path.join(ROOT, rel));

const SWITCHER = 'src/components/org-switcher.tsx';
const TOP_BAR_SWITCHER = 'src/components/layout/org-workspace-switcher.tsx';
const SWITCH_LIST = 'src/components/layout/tenant-switcher.tsx';
const ORG_NAV = 'src/components/layout/OrgSidebarNav.tsx';
const NEW_TENANT_PAGE = 'src/app/org/[orgSlug]/(app)/tenants/new/page.tsx';
const NEW_TENANT_FORM = 'src/app/org/[orgSlug]/(app)/tenants/new/NewTenantForm.tsx';
const NEW_WORKSPACE_UI = 'src/app/org/[orgSlug]/(app)/tenants/new/new-workspace-ui.ts';
const TENANTS_TABLE = 'src/app/org/[orgSlug]/(app)/tenants/TenantsTable.tsx';

describe('P01.4 — the org sidebar header is the module switcher, not a second workspace switcher', () => {
    // The header used to list the organization's workspaces, which the top
    // bar's `org-workspace-switcher.tsx` already does. Its behaviour is in
    // `tests/rendered/org-module-switcher.test.tsx`; this holds the mount.
    it('OrgSidebarNav mounts OrgModuleSwitcher', () => {
        const src = read(ORG_NAV);
        expect(src).toMatch(/import\s+\{\s*OrgModuleSwitcher\b[^}]*\}\s+from\s+['"]@\/components\/modules\/OrgModuleSwitcher['"]/);
        expect(src).toMatch(/<OrgModuleSwitcher\s*\/>/);
    });

    it('the old header switcher is gone, and the top bar still switches workspace', () => {
        expect(exists(SWITCHER)).toBe(false);
        expect(read(ORG_NAV)).not.toMatch(/@\/components\/org-switcher/);
        expect(read(TOP_BAR_SWITCHER)).toMatch(/<WorkspaceSwitchList\b/);
        expect(read(SWITCH_LIST)).toMatch(/href=\{`\/t\/\$\{[a-z]+\.slug\}\/dashboard`\}/);
    });

    it('does not also keep the old static "Portfolio" tagline (avoid duplicate header)', () => {
        const src = read(ORG_NAV);
        const matches = src.match(/Portfolio<\/p>/g) ?? [];
        expect(matches.length).toBe(0);
    });
});

describe('Epic O-4 — new-tenant page structural contract', () => {
    it('server page + client form both exist', () => {
        expect(exists(NEW_TENANT_PAGE)).toBe(true);
        expect(exists(NEW_TENANT_FORM)).toBe(true);
    });

    it('server page declares dynamic = "force-dynamic"', () => {
        expect(read(NEW_TENANT_PAGE)).toMatch(
            /export\s+const\s+dynamic\s*=\s*['"]force-dynamic['"]/,
        );
    });

    it('server page resolves OrgContext, gates on canCreateTenants, and routes errors to notFound()', () => {
        const src = read(NEW_TENANT_PAGE);
        expect(src).toMatch(/getOrgCtx\s*\(\s*\{[^}]*orgSlug/);
        expect(src).toMatch(/}\s*catch\b[\s\S]*?notFound\s*\(\s*\)/);
        // Creating is `canCreateTenants` (Infleqt Audit 1a: an audit firm's
        // admin may open a client; elsewhere it equals `canManageTenants`).
        expect(src).toMatch(/ctx\.permissions\.canCreateTenants/);
        // A member who may not create one is TOLD so (#4844), rather than
        // thrown into the root error boundary as a crash.
        expect(src).toMatch(/<OrgForbiddenPage\b/);
        expect(src).not.toMatch(/throw\s+forbidden\(/);
    });

    it('client form is a "use client" component using shared form primitives', () => {
        const src = read(NEW_TENANT_FORM);
        expect(src).toMatch(/^['"]use client['"]/);
        expect(src).toMatch(/from\s+['"]@\/components\/ui\/form-field['"]/);
        expect(src).toMatch(/from\s+['"]@\/components\/ui\/input['"]/);
        expect(src).toMatch(/from\s+['"]@\/components\/ui\/button['"]/);
    });

    it('renders all three spec fields (name, slug, framework)', () => {
        const src = read(NEW_TENANT_FORM);
        expect(src).toContain('org-new-tenant-name');
        expect(src).toContain('org-new-tenant-slug');
        expect(src).toContain('org-new-tenant-framework-group');
    });

    it('POSTs to /api/org/{slug}/tenants with name + slug, and a year end only for an audit firm', () => {
        const src = read(NEW_TENANT_FORM);
        expect(src).toMatch(/`\/api\/org\/\$\{orgSlug\}\/tenants`/);
        // The request body uses the API's two fields. Framework lives
        // client-side and drives the post-creation redirect target only.
        // The year end (1a) rides only on an audit firm's form, and only when
        // chosen: `tests/rendered/firm-console.test.tsx` holds the body sent.
        // The module choice (P12.3b) rides only where the organization holds
        // modules: `tests/rendered/org-new-workspace-modules.test.tsx` holds it.
        expect(src).toMatch(
            /body:\s*JSON\.stringify\(\{\s*name:[^,]+,\s*slug:[^,]+,\s*\.\.\.\(audit && yearEnd \? \{ financialYearEnd: yearEnd \} : \{\}\),\s*\.\.\.\(choosesModules \? \{ modules: [^}]+\} : \{\}\),\s*\}\)/,
        );
    });

    it('redirects to the chosen framework\'s install page when one is picked, otherwise dashboard', () => {
        // Where a new workspace opens is one function (P12.3b), which the form
        // calls for the direct redirect and for the review's "Open workspace";
        // `tests/rendered/org-new-workspace-form.test.tsx` holds where it goes.
        const form = read(NEW_TENANT_FORM);
        expect(form).toMatch(/router\.push\(newWorkspaceLanding\(\{ slug: newSlug, access: null, framework, audit \}\)\)/);
        const landing = read(NEW_WORKSPACE_UI);
        expect(landing).toMatch(/return `\/t\/\$\{slug\}\/dashboard`;/);
        // The install page itself (#4844): the frameworks list never read
        // the `?install=` hint this used to pass.
        expect(landing).toMatch(/return `\/t\/\$\{slug\}\/frameworks\/\$\{framework\}\/install`;/);
        expect(form).not.toMatch(/\?install=/);
        expect(landing).not.toMatch(/\?install=/);
    });

    it('validates the slug with the API contract regex before sending', () => {
        // Mirrors `SlugField` in `organization.schemas.ts` — fail fast
        // in the UI rather than waiting on a 400 round-trip.
        const src = read(NEW_TENANT_FORM);
        expect(src).toMatch(/SLUG_RE\s*=\s*\//);
        expect(src).toMatch(/SLUG_RE\.test\(trimmedSlug\)/);
    });

    it('renders submit/cancel/error/loading states with stable test-ids', () => {
        const src = read(NEW_TENANT_FORM);
        for (const id of [
            'org-new-tenant-submit',
            'org-new-tenant-cancel',
            'org-new-tenant-error',
            'org-new-tenant-back',
            'org-new-tenant-form',
        ]) {
            expect(src).toContain(id);
        }
    });
});

describe('Epic O-4 — Tenant list page exposes a "New tenant" CTA when permitted', () => {
    it('TenantsTable links to /org/{slug}/tenants/new and gates on canManageTenants', () => {
        const src = read(TENANTS_TABLE);
        expect(src).toMatch(/from\s+['"]@\/lib\/org-context-provider['"]/);
        expect(src).toMatch(/perms\.canManageTenants/);
        expect(src).toMatch(/`\/org\/\$\{orgSlug\}\/tenants\/new`/);
        expect(src).toContain('org-tenants-new-link');
    });
});
