/**
 * CRM search (Inflect Business P03.2): one query over the accounts, people,
 * leads and deals the caller may see.
 *
 * - Names are searched by their name key (Latin accents folded, Cyrillic kept
 *   as its own letters), so `Петров` finds `ПЕТРОВ` and `Muller` finds
 *   `Müller`.
 * - An e-mail address or a phone number is matched by its keyed lookup hash,
 *   exactly, never by part of the value: the values are encrypted at rest.
 * - A company number is matched exactly, after the same normalisation as an
 *   identifier, on an account's identifiers and on a lead.
 * - Every type is read with the caller's own scope: a private account or
 *   person is its owner's alone, a deal is seen as its account is, and a lead
 *   is its owner's or a sales manager's. A record the caller cannot see is
 *   never a hit, and never counted.
 * - A deal is found by its own title. Its account's name finds the account.
 * - A hit names the record, never its contact detail.
 *
 * Each type is read one past its cap, so `truncated` is a fact the caller
 * holds rather than one it cannot observe.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { emailForLookup, nameKey, phoneForLookup } from '@/lib/crm/normalize';
import { assertCrm, visibleDealWhere, visibleLeadWhere, visiblePersonWhere, visibleRecordWhere } from './policy';
import type { ModuleSearchAnswer, ModuleSearchHit } from '@/lib/search/module-search';
import { crmEmailHash, crmPhoneHash } from './records';
import { escapeLike } from '@/lib/db/like-text';

/** Hits per type by default, and at most. */
export const CRM_SEARCH_PER_TYPE_DEFAULT = 10;
export const CRM_SEARCH_PER_TYPE_MAX = 25;
/** A query longer than this is cut, never refused. */
export const CRM_SEARCH_QUERY_MAX = 200;
/** A name search needs at least this many characters of name key. */
export const CRM_SEARCH_NAME_MIN = 2;

export type CrmSearchBasis = 'NAME' | 'EMAIL' | 'PHONE' | 'COMPANY_NUMBER';

export interface CrmSearchHit {
    id: string;
    /** The account's or person's name, a deal's title; a lead's person, else its company, else empty. */
    title: string;
    /** A lead's company, when its title is the person; a deal's account. */
    subtitle: string | null;
    /** An account's or a lead's status, or the kind of a deal's stage; null for a person. */
    status: string | null;
    /** Every way the query matched this record. */
    basis: CrmSearchBasis[];
}

export interface CrmSearchResult {
    query: string;
    accounts: CrmSearchHit[];
    people: CrmSearchHit[];
    leads: CrmSearchHit[];
    deals: CrmSearchHit[];
    /** A type with more hits than were returned. */
    truncated: { accounts: boolean; people: boolean; leads: boolean; deals: boolean };
}

/** A company number as typed, upper case and separators removed, or null. */
function companyNumberOf(q: string): string | null {
    const value = q.toUpperCase().replace(/[^0-9A-Z]/g, '');
    // A company number carries digits; a word alone is a name.
    return value.length >= 4 && /[0-9]/.test(value) ? value : null;
}

/** The value with a two-letter jurisdiction prefix removed, as identifiers are stored. */
function withoutPrefix(value: string): string | null {
    return /^[A-Z]{2}[0-9]/.test(value) ? value.slice(2) : null;
}

function cap(perType: number | undefined): number {
    if (!perType || !Number.isFinite(perType) || perType <= 0) return CRM_SEARCH_PER_TYPE_DEFAULT;
    return Math.min(Math.floor(perType), CRM_SEARCH_PER_TYPE_MAX);
}

function emptyResult(query: string): CrmSearchResult {
    return { query, accounts: [], people: [], leads: [], deals: [], truncated: { accounts: false, people: false, leads: false, deals: false } };
}

/** Search the CRM records the caller may see. */
export async function searchCrm(
    ctx: RequestContext,
    rawQuery: string,
    opts: { perType?: number } = {},
): Promise<CrmSearchResult> {
    await assertCrm(ctx, 'view', 'CrmRecord');
    const query = (rawQuery ?? '').trim().slice(0, CRM_SEARCH_QUERY_MAX);
    if (!query) return emptyResult(query);
    const take = cap(opts.perType);

    const key = nameKey(query);
    const byName = key.length >= CRM_SEARCH_NAME_MIN ? key : null;
    const email = emailForLookup(query);
    const emailHash = email ? crmEmailHash(email) : null;
    // An address is never also read as a phone number or a company number.
    const phone = email ? null : phoneForLookup(query);
    const phoneHash = phone ? crmPhoneHash(phone) : null;
    const number = email ? null : companyNumberOf(query);
    const numbers = number ? Array.from(new Set([number, withoutPrefix(number)].filter((v): v is string => !!v))) : [];

    return runInTenantContext(ctx, async (db) => {
        // Accounts: by name, or by an identifier they carry.
        const accountTerms: Prisma.CrmAccountWhereInput[] = [];
        if (byName) accountTerms.push({ nameKey: { contains: escapeLike(byName) } });
        if (numbers.length > 0) {
            accountTerms.push({ identifiers: { some: { kind: { in: ['COMPANY_NUMBER', 'VAT_NUMBER'] }, value: { in: numbers } } } });
        }
        const accounts =
            accountTerms.length === 0
                ? []
                : await db.crmAccount.findMany({
                      where: { tenantId: ctx.tenantId, AND: [visibleRecordWhere(ctx), { OR: accountTerms }] },
                      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
                      take: take + 1,
                      select: {
                          id: true,
                          name: true,
                          nameKey: true,
                          status: true,
                          // `in: []` matches nothing, so a name search reads no identifier.
                          identifiers: {
                              where: { kind: { in: ['COMPANY_NUMBER', 'VAT_NUMBER'] }, value: { in: numbers } },
                              select: { id: true },
                              take: 1,
                          },
                      },
                  });

        // People: by name, or by the hash of an address or a number.
        const personTerms: Prisma.CrmPersonWhereInput[] = [];
        if (byName) personTerms.push({ nameKey: { contains: escapeLike(byName) } });
        if (emailHash) personTerms.push({ emailHash });
        if (phoneHash) personTerms.push({ phoneHash });
        const people =
            personTerms.length === 0
                ? []
                : await db.crmPerson.findMany({
                      where: { tenantId: ctx.tenantId, AND: [visiblePersonWhere(ctx), { OR: personTerms }] },
                      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
                      take: take + 1,
                      select: { id: true, fullName: true, nameKey: true, emailHash: true, phoneHash: true },
                  });

        // Leads: by person or company name, hash, or company number.
        const leadTerms: Prisma.CrmLeadWhereInput[] = [];
        if (byName) {
            leadTerms.push({ personNameKey: { contains: escapeLike(byName) } }, { companyNameKey: { contains: escapeLike(byName) } });
        }
        if (emailHash) leadTerms.push({ emailHash });
        if (phoneHash) leadTerms.push({ phoneHash });
        if (numbers.length > 0) leadTerms.push({ companyNumber: { in: numbers } });
        const leads =
            leadTerms.length === 0
                ? []
                : await db.crmLead.findMany({
                      where: { tenantId: ctx.tenantId, AND: [visibleLeadWhere(ctx), { OR: leadTerms }] },
                      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
                      take: take + 1,
                      select: {
                          id: true,
                          status: true,
                          personName: true,
                          companyName: true,
                          personNameKey: true,
                          companyNameKey: true,
                          emailHash: true,
                          phoneHash: true,
                          companyNumber: true,
                      },
                  });

        // Deals: by title, at the accounts the caller may see.
        const deals = !byName
            ? []
            : await db.crmDeal.findMany({
                  where: { tenantId: ctx.tenantId, AND: [visibleDealWhere(ctx), { titleKey: { contains: escapeLike(byName) } }] },
                  orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
                  take: take + 1,
                  select: { id: true, title: true, account: { select: { name: true } }, stage: { select: { kind: true } } },
              });

        const nameHit = (k: string | null | undefined) => (byName && k ? k.includes(byName) : false);
        return {
            query,
            accounts: accounts.slice(0, take).map((a) => ({
                id: a.id,
                title: a.name,
                subtitle: null,
                status: a.status,
                basis: [
                    ...(nameHit(a.nameKey) ? (['NAME'] as const) : []),
                    ...(a.identifiers.length > 0 ? (['COMPANY_NUMBER'] as const) : []),
                ],
            })),
            people: people.slice(0, take).map((p) => ({
                id: p.id,
                title: p.fullName,
                subtitle: null,
                status: null,
                basis: [
                    ...(nameHit(p.nameKey) ? (['NAME'] as const) : []),
                    ...(emailHash && p.emailHash === emailHash ? (['EMAIL'] as const) : []),
                    ...(phoneHash && p.phoneHash === phoneHash ? (['PHONE'] as const) : []),
                ],
            })),
            leads: leads.slice(0, take).map((l) => ({
                id: l.id,
                title: l.personName ?? l.companyName ?? '',
                subtitle: l.personName ? l.companyName : null,
                status: l.status,
                basis: [
                    ...(nameHit(l.personNameKey) || nameHit(l.companyNameKey) ? (['NAME'] as const) : []),
                    ...(emailHash && l.emailHash === emailHash ? (['EMAIL'] as const) : []),
                    ...(phoneHash && l.phoneHash === phoneHash ? (['PHONE'] as const) : []),
                    ...(l.companyNumber && numbers.includes(l.companyNumber) ? (['COMPANY_NUMBER'] as const) : []),
                ],
            })),
            deals: deals.slice(0, take).map((d) => ({
                id: d.id,
                title: d.title,
                subtitle: d.account.name,
                status: d.stage.kind,
                basis: ['NAME' as const],
            })),
            truncated: {
                accounts: accounts.length > take,
                people: people.length > take,
                leads: leads.length > take,
                deals: deals.length > take,
            },
        };
    });
}

/** Hits per type in the command palette. */
export const CRM_QUICK_SEARCH_PER_TYPE = 5;

/**
 * The same search as the command palette reads it: one ranked list, accounts
 * first, each hit a link to its record. `moreHref` is set only when a type had
 * more hits than it shows, and opens the CRM search page with the same words.
 */
export async function quickSearchCrm(ctx: RequestContext, rawQuery: string): Promise<ModuleSearchAnswer> {
    const found = await searchCrm(ctx, rawQuery, { perType: CRM_QUICK_SEARCH_PER_TYPE });
    const base = `/t/${encodeURIComponent(ctx.tenantSlug ?? '')}/crm`;
    const hitsOf = (type: string, hits: CrmSearchHit[], hrefOf: (id: string) => string): ModuleSearchHit[] =>
        hits.map((h) => ({ type, id: h.id, title: h.title, subtitle: h.subtitle, href: `${base}/${hrefOf(encodeURIComponent(h.id))}`, matchedIn: h.basis[0] ?? 'NAME', snippet: null }));
    const cut = Object.values(found.truncated).some(Boolean);
    return {
        hits: [
            ...hitsOf('account', found.accounts, (id) => `accounts/${id}`),
            ...hitsOf('person', found.people, (id) => `people/${id}`),
            ...hitsOf('lead', found.leads, (id) => `leads/${id}`),
            ...hitsOf('deal', found.deals, (id) => `deals?deal=${id}`),
        ],
        meta: cut ? { moreHref: `${base}/search?q=${encodeURIComponent(found.query)}` } : {},
    };
}
