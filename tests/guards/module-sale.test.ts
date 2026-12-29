/**
 * Islestone 8.1a: how far the sale of a module has come, and what may not move by
 * accident on the way.
 *
 * An organization's module can be taken from it by one word in a list. On a hosted server a
 * module that is put on `COMMERCIALLY_GOVERNED_MODULES` is closed at once for whoever holds
 * it without a subscription, and a stored offer that a running container does not know fails
 * its whole read. Neither shows in a test of the code that was changed. So this guard holds:
 *
 *   - every module organizations held before it was sold keeps its protection
 *     (`MODULES_HELD_BEFORE_SALE`), asked of the real rule and not of the list: put on sale,
 *     it stays in full where no subscription covers it;
 *   - the two lists of a sale move together: a module is governed by a subscription exactly
 *     while an offer that covers it is sold. One without the other either closes a module that
 *     nobody can buy, or sells what everybody has. The order of the releases is written down in
 *     `docs/inflect-business/islestone-module.md`, "How the module goes on sale";
 *   - what comes from outside, and what a page lists, asks the offers that are SOLD, and the one
 *     writer refuses any other before it reads or stores a thing;
 *   - nothing beside that writer gives an organization a subscription: no migration, seed or
 *     script (`module-subscription-single-seam.test.ts` holds `src`);
 *   - every offer has its name in every language, on the plans page and in the audit log, so the
 *     first row of a new one is not shown as a code.
 */
import * as fs from 'node:fs';

import { COMMERCIALLY_GOVERNED_MODULES, MODULE_OFFERS, SOLD_OFFERS, commercialTermsOf, isSoldOffer, offersCovering } from '@/lib/billing/module-plans';
import { GRANTED_MODULES } from '@/lib/modules/gate';

import { withModuleOnSale } from '../helpers/module-on-sale';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, declarationOf, functionBodyOf, sqlCodeOf } from '../helpers/source-blocks';

const WRITER = 'src/app-layer/usecases/module-subscriptions.ts';
const AUDIT_TABLE = 'src/app/org/[orgSlug]/(app)/audit/AuditLogTable.tsx';
/** The two routes that take an offer from outside, and the schema each reads its body with. */
const ROUTES = [
    ['src/app/api/admin/organizations/[slug]/module-subscriptions/route.ts', 'Body'],
    ['src/app/api/org/[orgSlug]/module-plans/trials/route.ts', 'TrialSchema'],
] as const;
/** Sold from their first grant: nobody ever held one without a subscription on a hosted server. */
const SOLD_FROM_THE_START = ['CRM', 'ERP'];

const read = (rel: string) => fs.readFileSync(rel, 'utf8');
const messages = (lang: string) => JSON.parse(read(`messages/${lang}.json`)) as { org: { modules: { plans: { offer: Record<string, string> } }; audit: Record<string, string> } };

describe('the sale of a module', () => {
    const heldBefore = GRANTED_MODULES.filter((m) => !SOLD_FROM_THE_START.includes(m));

    it('takes a module held before it was sold from no organization without a subscription', async () => {
        expect(heldBefore).toContain('PM');
        for (const m of heldBefore) {
            const [term] = await withModuleOnSale(m, () => commercialTermsOf([], new Date(), 'SAAS', [m]));
            expect(term).toMatchObject({ module: m, access: 'FULL', seats: null });
        }
        // The rule it is held against: a module sold from the start is closed without one.
        expect(commercialTermsOf([], new Date(), 'SAAS', ['CRM'])[0].access).toBe('NONE');
    });

    it('is on both lists or on neither', () => {
        const covered = GRANTED_MODULES.filter((m) => offersCovering(m).some(isSoldOffer));
        expect([...COMMERCIALLY_GOVERNED_MODULES].sort()).toEqual([...covered].sort());
        expect(covered).toEqual(expect.arrayContaining(['CRM', 'ERP', 'PM']));
        // Whatever is sold is known, so that its rows are read.
        for (const offer of SOLD_OFFERS) expect(MODULE_OFFERS).toContain(offer);
    });

    it('is asked wherever an offer comes from outside or is listed on a page', () => {
        const takes = ROUTES.map(([route, schema]) => /\boffer: z\.enum\((\w+)\)/.exec(declarationOf(read(route), schema))?.[1]);
        expect(takes).toEqual(['SOLD_OFFERS', 'SOLD_OFFERS']);
        const outside = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
            .map(repoRelative)
            .filter((rel) => rel.startsWith('src/app/') || rel.startsWith('src/components/'));
        expect(outside.length).toBeGreaterThan(1000);
        expect(outside.filter((rel) => /\bMODULE_OFFERS\b/.test(codeOf(read(rel))))).toEqual([]);
        expect(functionBodyOf(read(WRITER), 'readModulePlansForOrganization')).toContain('SOLD_OFFERS.map(');
    });

    it('is the first thing the one writer asks', () => {
        const body = functionBodyOf(read(WRITER), 'recordModuleBillingEvent');
        const asked = body.indexOf('assertOfferSold(input.offer)');
        expect(asked).toBeGreaterThan(-1);
        for (const later of ['await ', 'prisma.', 'throw ']) expect(body.indexOf(later)).toBeGreaterThan(asked);
    });

    it('is written by no migration, seed or script', () => {
        const tables = 'OrganizationModuleSubscription|ModuleBillingEvent';
        const sql = repoFiles({ under: 'prisma', extensions: ['.sql'] }).map(repoRelative);
        expect(sql.length).toBeGreaterThan(700);
        const writesInSql = new RegExp(`\\b(INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+(ONLY\\s+)?(public\\.|"public"\\.)?"(${tables})"`, 'i');
        expect(writesInSql.test('INSERT INTO "ModuleBillingEvent" ("id")')).toBe(true);
        expect(sql.filter((rel) => writesInSql.test(sqlCodeOf(read(rel))))).toEqual([]);
        const code = [...repoFiles({ under: 'prisma', extensions: ['.ts', '.js', '.mjs'] }), ...repoFiles({ under: 'scripts', extensions: ['.ts', '.js', '.mjs', '.sh'] })].map(repoRelative);
        expect(code.length).toBeGreaterThan(50);
        expect(code.filter((rel) => new RegExp(`\\b(organizationModuleSubscription|moduleBillingEvent)\\b|"(${tables})"`).test(read(rel)))).toEqual([]);
    });
});

describe('the name of an offer', () => {
    it.each(['en', 'bg'])('stands in %s for the plans page and the audit log', (lang) => {
        const { org } = messages(lang);
        const keys = declarationOf(read(AUDIT_TABLE), 'MODULE_OFFER_LABEL_KEY');
        for (const offer of MODULE_OFFERS) {
            expect(org.modules.plans.offer[offer]).toBeTruthy();
            const key = new RegExp(`\\b${offer}: 'audit\\.(\\w+)'`).exec(keys)?.[1] ?? 'missing';
            expect({ offer, word: typeof org.audit[key] }).toEqual({ offer, word: 'string' });
        }
    });
});
