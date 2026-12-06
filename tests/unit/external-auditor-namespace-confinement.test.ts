/**
 * The External auditor's namespace stays its own (#6043, auditor step 14).
 *
 * The edge test (`external-auditor-edge-allowlist.test.ts`) proves every
 * tenant route outside the namespace refuses the role. This one proves the
 * server side of the same boundary, over the files on disk:
 *
 *   - the namespace's context builder, `getExternalAuditCtx`, is used by the
 *     namespace's routes and nowhere else in `src/app`;
 *   - every route in the namespace builds that context, never a member one
 *     (`getTenantCtx`, `getLegacyCtx`, `requirePermission`), and exports GET
 *     only;
 *   - the namespace's reads are the one module that reads for the role, and
 *     each of its exported list/get/download functions asks the area assert.
 */
import * as fs from 'fs';
import * as path from 'path';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import { repoFiles, repoRelative } from '../helpers/repo-files';

const NAMESPACE_API = 'src/app/api/t/[tenantSlug]/external-audit/';
const NAMESPACE_PAGES = 'src/app/t/[tenantSlug]/external-audit/';

const appFiles = repoFiles({ under: 'src/app', extensions: ['.ts', '.tsx'] }).map(repoRelative);
const namespaceRoutes = appFiles.filter((f) => f.startsWith(NAMESPACE_API) && f.endsWith('/route.ts'));
const read = (rel: string) => codeOf(fs.readFileSync(path.join(process.cwd(), rel), 'utf8'));

describe('the External auditor namespace', () => {
    it('has routes on disk (an empty population would pass everything below)', () => {
        expect(namespaceRoutes.length).toBeGreaterThanOrEqual(3);
    });

    it('`getExternalAuditCtx` is built only inside the namespace', () => {
        const outside = appFiles
            .filter((f) => !f.startsWith(NAMESPACE_API) && !f.startsWith(NAMESPACE_PAGES))
            .filter((f) => /\bgetExternalAuditCtx\b/.test(read(f)));
        expect(outside).toEqual([]);
    });

    it.each(namespaceRoutes)('%s builds the External auditor context, never a member one, and is GET only', (rel) => {
        const src = read(rel);
        expect(/\bgetExternalAuditCtx\(/.test(src)).toBe(true);
        expect(/\b(getTenantCtx|getLegacyCtx|requirePermission|requireAnyPermission)\b/.test(src)).toBe(false);
        const verbs = [...src.matchAll(/export const (GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)\b/g)].map((m) => m[1]);
        expect(verbs).toEqual(['GET']);
    });
});

describe('the namespace reads (`usecases/external-audit-reads.ts`)', () => {
    const src = codeOf(
        fs.readFileSync(path.join(__dirname, '../../src/app-layer/usecases/external-audit-reads.ts'), 'utf8'),
    );
    const exported = [...src.matchAll(/export async function (\w+)/g)].map((m) => m[1]);
    const dispatchers = new Set(['readExternalAuditArea', 'readExternalAuditRecord']);
    // Reads no register: it describes the caller's own grant, from the live
    // authority on `ctx` (the namespace's banner and navigation).
    const describesTheGrant = new Set(['getExternalAuditOverview']);

    it('exports the reads it is meant to', () => {
        expect(exported.length).toBeGreaterThanOrEqual(22);
    });

    it.each(exported.filter((n) => !dispatchers.has(n) && !describesTheGrant.has(n)))('%s asks the area assert first', (name) => {
        const body = functionBodyOf(src, name);
        const assertAt = body.indexOf('assertCanReadExternalAuditArea(');
        expect(assertAt).toBeGreaterThan(-1);
        // Nothing reads the database before the assert.
        const firstRead = body.search(/runInTenantContext\(|\bdb\.\w+\.\w+\(/);
        expect(firstRead === -1 || assertAt < firstRead).toBe(true);
    });

    it('the grant overview reads no register: only the tenant, the grant, the granter and the cycles', () => {
        const body = functionBodyOf(src, 'getExternalAuditOverview');
        const models = [...new Set([...body.matchAll(/\bdb\.(\w+)\.\w+\(/g)].map((m) => m[1]))].sort();
        expect(models).toEqual(['auditCycle', 'externalAuditorGrant', 'tenant', 'user']);
        // The granter by display name only.
        expect(/db\.user\.findFirst\(\{[^}]*\}, select: \{ name: true \} \}\)/.test(body)).toBe(true);
    });

    it('is never cached: the list cache keys ignore the grant', () => {
        expect(src).not.toMatch(/\bcachedListRead\b/);
    });
});
