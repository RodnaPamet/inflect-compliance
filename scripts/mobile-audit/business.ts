/**
 * The audit's CRM, ERP and client-data workspaces, made by `business-seed.ts`. The
 * workflow's `MODULE_PREVIEW_CRM_TENANTS` and `MODULE_PREVIEW_ERP_TENANTS` name
 * the same addresses, which `tests/guards/mobile-audit-schedule.test.ts` holds.
 * Each workspace's organization has the workspace's own address.
 */
import { resolve } from 'node:path';

export const BUSINESS_SLUGS = {
    /** CRM. */
    sales: 'acme-sales',
    /** ERP: the books, stock, purchasing and payments. */
    books: 'acme-books',
    /** ERP: employments, payroll and declarations. */
    people: 'acme-people',
    /** A client of an audit firm of its own, with imported data and inventory work. */
    stock: 'acme-stock',
} as const;

/** Where each group of pages is measured, most specific first. */
const ROOTS: ReadonlyArray<readonly [root: string, slug: string]> = [
    ['/t/[tenantSlug]/crm', BUSINESS_SLUGS.sales],
    ['/t/[tenantSlug]/admin/crm', BUSINESS_SLUGS.sales],
    ['/org/[orgSlug]/crm', BUSINESS_SLUGS.sales],
    ['/t/[tenantSlug]/erp/hr', BUSINESS_SLUGS.people],
    ['/t/[tenantSlug]/erp', BUSINESS_SLUGS.books],
    ['/t/[tenantSlug]/admin/erp', BUSINESS_SLUGS.books],
    ['/org/[orgSlug]/erp', BUSINESS_SLUGS.books],
    ['/t/[tenantSlug]/audits/datasets', BUSINESS_SLUGS.stock],
    ['/t/[tenantSlug]/audits/inventory', BUSINESS_SLUGS.stock],
    ['/t/[tenantSlug]/audits/profitability', BUSINESS_SLUGS.stock],
];

/** The workspace a CRM, ERP or client-data page is measured in; null for every other page. */
export function businessSlugOf(pattern: string): string | null {
    return ROOTS.find(([root]) => pattern === root || pattern.startsWith(`${root}/`))?.[1] ?? null;
}

/** Where the seed leaves the customer's booking link, which is shown once and never stored readable: git-ignored, and never in the shared temporary folder. */
export const BUSINESS_BOOKING_TOKEN_FILE = resolve(__dirname, '..', '..', 'tmp', 'mobile-audit-booking-token');
