/**
 * Infleqt Audit 0H — an audit firm's own people cannot change its edition.
 *
 * `Organization.productEdition` decides what every workspace of the
 * organization may reach, so it has ONE writer, the platform operator's
 * (`setOrganizationEditionAsPlatform`), behind ONE route that asks the
 * platform key and nothing a firm's member, owner or API key holds. This
 * guard holds that shape over the source:
 *
 *   - every write of an `Organization` row outside that usecase names no
 *     edition, so an org owner's settings, an org's creation or a future
 *     writer cannot carry one;
 *   - no raw SQL in `src/` names the column, but the gates' one read
 *     (`isGateFactsRead`);
 *   - the usecase has exactly one caller, a platform-key route outside the
 *     tenant and organization trees, which checks the key before it calls.
 *
 * The behaviour is in `tests/integration/org-product-edition.test.ts`.
 */
import { isGateFactsRead } from '../helpers/gate-facts';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf } from '../helpers/source-blocks';
import * as fs from 'node:fs';

const WRITER = 'src/app-layer/usecases/org-product-edition.ts';
const ROUTE = 'src/app/api/admin/organizations/[slug]/edition/route.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));

const ORG_WRITE = /\.organization\.(create|createMany|update|updateMany|upsert)\s*\(/;

describe('Organization.productEdition has one writer', () => {
    it('finds the organization writers it judges', () => {
        // The denominator: an empty population would pass every check below.
        const writers = sources.filter((s) => ORG_WRITE.test(s.code)).map((s) => s.rel);
        expect(writers).toContain(WRITER);
        expect(writers.length).toBeGreaterThan(1);
    });

    it('no other organization writer names the edition', () => {
        const offenders = sources
            .filter((s) => s.rel !== WRITER && ORG_WRITE.test(s.code) && /\bproductEdition\b/.test(s.code))
            .map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('no raw SQL in src names the column, but the gates’ one read', () => {
        const offenders = sources.filter((s) => /"productEdition"/.test(s.code) && !isGateFactsRead(s)).map((s) => s.rel);
        expect(offenders).toEqual([]);
    });

    it('the writer is called from the platform route alone', () => {
        const callers = sources
            .filter((s) => s.rel !== WRITER && /\bsetOrganizationEditionAsPlatform\b/.test(s.code))
            .map((s) => s.rel);
        expect(callers).toEqual([ROUTE]);
    });

    it('that route is outside the tenant and organization trees, and checks the platform key before writing', () => {
        expect(ROUTE.startsWith('src/app/api/admin/')).toBe(true);
        const route = sources.find((s) => s.rel === ROUTE)?.code ?? '';
        const keyAt = route.indexOf('verifyPlatformApiKey(');
        const writeAt = route.indexOf('setOrganizationEditionAsPlatform(');
        expect(keyAt).toBeGreaterThan(-1);
        expect(writeAt).toBeGreaterThan(keyAt);
        // Nothing a firm's people hold is read: no session, no tenant or org context.
        expect(route).not.toMatch(/\b(getTenantCtx|getLegacyCtx|getOrgCtx|getServerSession|auth\(\))/);
    });
});
