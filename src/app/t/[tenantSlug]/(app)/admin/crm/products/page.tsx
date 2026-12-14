import { listCrmProducts } from '@/app-layer/usecases/crm/products';
import { getCrmQuoteSettings } from '@/app-layer/usecases/crm/quote-settings';
import { gateAdminPage } from '../../_lib/admin-page-gate';
import { ProductsClient } from './ProductsClient';
import { PRODUCT_PAGE_SIZE, productListPath, productListQuery, productRowOf } from './product-settings-ui';

export const dynamic = 'force-dynamic';

/**
 * CRM's product catalogue: a page of CRM's section of the admin console
 * (Inflect Business P06.3d, U24). A sales manager adds, edits and retires
 * the products a quote line may start from. Gated here before the read
 * (`admin.view` and `crm.team_manage`, the key every product route takes);
 * the section's layout has already asked the module gate. The first page is
 * read here, through the usecase the API uses, for the filters in the URL;
 * the browser then asks the API for the same list.
 */
export default async function CrmProductSettingsPage({
    params,
    searchParams,
}: {
    params: Promise<{ tenantSlug: string }>;
    searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
    const gate = await gateAdminPage('/admin/crm/products', params);
    if (!gate.allowed) return gate.forbidden;
    const { ctx, tenantSlug } = gate;
    const sp = await searchParams;
    const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
    const query = productListQuery({ retired: first(sp.retired), q: first(sp.q) });
    const [page, settings] = await Promise.all([
        listCrmProducts(ctx, { ...query, limit: PRODUCT_PAGE_SIZE }),
        getCrmQuoteSettings(ctx),
    ]);
    return (
        <ProductsClient
            tenantSlug={tenantSlug}
            initial={{ products: page.products.map(productRowOf), nextCursor: page.nextCursor }}
            initialPath={productListPath(query)}
            initialFilters={{
                ...(query.includeRetired ? { retired: 'include' } : {}),
                ...(query.q ? { q: query.q } : {}),
            }}
            defaultTaxRatePercent={settings.defaultTaxRatePercent}
        />
    );
}
