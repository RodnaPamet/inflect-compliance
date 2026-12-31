/**
 * The calendar-connections route is gated, audited, and takes no userId.
 *
 * Three properties, each of which fails silently if it regresses:
 *
 *   GATED     `calendar` is not one of the 13 PRIVILEGED_ROOTS, so the
 *             api-permission-coverage guardrail does not scan this file. An
 *             ungated route here would ship with CI green.
 *   AUDITED   `requireAnyPermission` delegates to `requirePermission`, which
 *             writes AUTHZ_DENIED. A hand-rolled check would refuse the request
 *             and leave no record — an UNLOGGED gate, which is worse than a
 *             lenient one because nothing shows it fired.
 *   SELF-ONLY the route must have no way to NAME another user. Keying off
 *             `ctx.userId` is not a policy that can be got wrong later; a
 *             `userId` parameter is.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

// #2246 Class A — `codeOf` masks comments at the READ SEAM, so this guard can
// no longer be satisfied by a COMMENT naming the thing its assertion is about.
// EVERY read here is wrapped because every path this file reads is a
// TypeScript-alike — re-derived per file, not assumed from the directory — so
// there is no second language needing its own reader. String literals are KEPT.
import { codeOf } from '../helpers/source-blocks';

const ROOT = path.resolve(__dirname, '../..');
const ROUTE = 'src/app/api/t/[tenantSlug]/calendar/connections/route.ts';
const src = codeOf(fs.readFileSync(path.join(ROOT, ROUTE), 'utf8'));
const codeOnly = codeOf(src);

/** What one verb exports, up to the next. */
const verbs = new Map(codeOnly.split(/^export const /m).slice(1).map((decl) => [decl.slice(0, decl.indexOf(' ')), decl]));

describe('every verb is gated', () => {
    it('the route has these and no others', () => {
        expect([...verbs.keys()]).toEqual(['GET', 'POST', 'DELETE']);
    });

    it.each(['GET', 'POST', 'DELETE'])('%s is wrapped in requireAnyPermission', (verb) => {
        // Comments stripped — a docblock promising a gate must not satisfy this.
        expect(verbs.get(verb)?.slice(0, 300)).toMatch(/requireAnyPermission[\s\S]{0,80}CALENDAR_BASELINE_PERMISSIONS/);
    });

    it('uses the DERIVED baseline, not a hand-written key list', () => {
        // CALENDAR_BASELINE_PERMISSIONS is computed from the 19 sources' own
        // per-source keys, so it cannot drift from what the calendar shows. An
        // inline array here would be a second list to maintain, and the way it
        // rots is by staying green while a source is added.
        // The import names WHERE the baseline comes from. The bare name also
        // matched both verbs' uses, which the case above already holds (#4659).
        expect(codeOnly).toMatch(
            /import \{ CALENDAR_BASELINE_PERMISSIONS \} from '@\/app-layer\/usecases\/compliance-calendar'/,
        );
        expect(codeOnly).not.toMatch(/requireAnyPermission\s*(<[^>]*>)?\s*\(\s*\[/);
    });

    it('introduces no bespoke calendar.* permission key', () => {
        // A separate key would let a role be granted "connect" while holding
        // none of the view permissions — i.e. nothing to connect ABOUT — and
        // costs edits across PermissionSet, all five role branches, a
        // duplicated schema in the admin roles page, and five test files.
        expect(codeOnly).not.toMatch(/'calendar\.(connect|disconnect|manage)'/);
    });

    it('is wrapped in withApiErrorHandling, so a throw becomes a typed response', () => {
        // Each verb by name: one bare `withApiErrorHandling(` was satisfied by
        // either of the two, so either could lose its wrapper (#4659).
        expect(codeOnly).toMatch(/export const GET = withApiErrorHandling\(/);
        expect(codeOnly).toMatch(/export const POST = withApiErrorHandling\(/);
        expect(codeOnly).toMatch(/export const DELETE = withApiErrorHandling\(/);
    });
});

describe('the route cannot act on another user', () => {
    it('takes no userId from the request', () => {
        // Not "does not use it" — has no way to obtain it. searchParams is read
        // exactly once, for `provider`.
        expect(codeOnly).not.toMatch(/searchParams\.get\(\s*['"]userId['"]/);
        expect(codeOnly).not.toMatch(/params\.userId|body\.userId|\buserId\b\s*[:=]/);
    });

    it('passes ctx straight through to the usecase', () => {
        // The usecases key off ctx.userId internally; the route never names a
        // user at all.
        expect(codeOnly).toMatch(/listCalendarConnections\(ctx\)/);
        expect(codeOnly).toMatch(/disconnectCalendar\(ctx, provider\)/);
        expect(codeOnly).toMatch(/changeCalendarConnection\(ctx, provider, change\)/);
    });

    it.each(['POST', 'DELETE'])('%s validates the provider rather than forwarding whatever arrived', (verb) => {
        expect(verbs.get(verb)).toMatch(/if \(!isCalendarProviderId\(provider\)\) \{\s*throw badRequest/);
    });
});

describe('the guardrail interaction is respected', () => {
    it('calendar is NOT a privileged root — so this file is unscanned, which is why the test above exists', () => {
        // Stated as an assertion so that if `calendar` is ever ADDED to
        // PRIVILEGED_ROOTS, this fails and whoever did it is told to check
        // whether the ROUTE_PERMISSIONS half was added in the same diff.
        const guard = codeOf(fs.readFileSync(
            path.join(ROOT, 'tests/guardrails/api-permission-coverage.test.ts'),
            'utf8',
        ));
        const roots = [...guard.matchAll(/relPath:\s*'([^']+)'/g)].map((m) => m[1]);
        expect(roots.length).toBeGreaterThan(10);
        expect(roots).not.toContain('src/app/api/t/[tenantSlug]/calendar');
    });

    it('adds no ROUTE_PERMISSIONS rule', () => {
        // A rule without `calendar` in PRIVILEGED_ROOTS is an ORPHAN: the
        // guardrail iterates its rules and requires each to match a file
        // discovered from those roots, so the rule alone turns CI red. The two
        // edits must land together or neither.
        const rules = codeOf(fs.readFileSync(path.join(ROOT, 'src/lib/security/route-permissions.ts'), 'utf8'));
        expect(rules).not.toMatch(/calendar\/connections/);
    });
});

describe('the disconnect goes through the usecase that orders it', () => {
    it('the route revokes nothing itself — disconnectCalendar removes the events first', () => {
        // Revoking first destroys the token, and the pushed events are then
        // stranded in the person's calendar with no credential left to remove
        // them. The ORDER is proven behaviourally in
        // tests/unit/calendar-push-person.test.ts ("events FIRST, token AFTER");
        // this only holds the route to that usecase. It used to check that a
        // comment in the route said so, which a reworded comment could break and
        // a reversed implementation could not.
        expect(codeOnly).not.toMatch(/revokeCalendarConnection\(/);
    });
});
