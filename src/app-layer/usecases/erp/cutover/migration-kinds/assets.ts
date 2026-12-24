/**
 * The former register's assets, drafted and submitted as opening records
 * (Inflect Business P27.1). A second person approves each one; they post no
 * journal, because the opening balances already hold their cost.
 */
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext } from '@/lib/db-context';
import { dateAsDay, periodOfDay } from '@/lib/erp/books';
import { sourceMinor, type AssetComponentContent } from '@/lib/erp/cutover/migration';
import { draftErpAsset, submitErpAsset } from '../../assets/assets';
import { assertPackSignedInTx, heldFor, loadedAs, refusalCode, toEuroFrom, type KindLoader, type PackRow, type RowOutcome, type StagedRow } from '../migration-support';

const ZERO = BigInt(0);
export const assetCommandId = (rowId: string): string => `mig:${rowId}`;

export interface EuroComponent { readonly cost: bigint; readonly residual: bigint; readonly priorBook: bigint; readonly priorTax: bigint }

/** One component in euro, figure by figure. */
export function euroComponent(sourceCurrency: string, c: AssetComponentContent): EuroComponent {
    const euro = (text: string | undefined) => toEuroFrom(sourceCurrency)(sourceMinor(text ?? '0') ?? ZERO);
    const cost = euro(c.cost);
    const priorBook = euro(c.priorBook);
    const residual = euro(c.residual);
    // Converted one by one, the residual value and the earlier depreciation of
    // an asset that is written down fully can come to a cent more than its cost.
    const left = cost - priorBook;
    return { cost, priorBook, priorTax: euro(c.priorTax), residual: residual - left === BigInt(1) ? left : residual };
}

async function bring(ctx: RequestContext, pack: PackRow, openingPeriod: string, row: StagedRow<'ASSETS'>, classId: string, there: AssetHead | undefined): Promise<RowOutcome> {
    const a = row.content;
    const { bookId, sourceCurrency } = pack;
    let asset = there;
    if (!asset) {
        const drafted = await draftErpAsset(ctx, bookId, {
            commandId: assetCommandId(row.id), label: a.label, classId, source: { kind: 'OPENING', openingPeriod }, reference: a.reference, acquiredOn: a.acquiredOn, inServiceOn: a.inServiceOn,
            components: a.components.map((c) => {
                const e = euroComponent(sourceCurrency, c);
                return {
                    label: c.label, costMinor: Number(e.cost), lifeMonths: c.lifeMonths, residualMinor: Number(e.residual), priorBookMinor: Number(e.priorBook), priorTaxMinor: Number(e.priorTax),
                    ...(c.taxRateBp === undefined ? {} : { taxRateBp: c.taxRateBp }),
                };
            }),
        }, (db) => assertPackSignedInTx(db, ctx, pack.id));
        asset = { id: drafted.id, version: drafted.version, assetStatus: drafted.assetStatus };
    }
    if (asset.assetStatus === 'REJECTED' || asset.assetStatus === 'WITHDRAWN') return heldFor(row, 'ERP_MIGRATION_ASSET_GIVEN_UP');
    if (asset.assetStatus === 'DRAFT') await submitErpAsset(ctx, bookId, asset.id, { expectedVersion: asset.version });
    return loadedAs(row, 'FixedAsset', asset.id);
}
interface AssetHead { id: string; version: number; assetStatus: string }

export const loadAssets: KindLoader<'ASSETS'> = async (ctx, chunk) => {
    const { pack, rows } = chunk;
    const openingPeriod = periodOfDay(dateAsDay(pack.cutoverDay));
    const { classes, existing } = await runInTenantContext(ctx, async (db) => ({
        classes: await db.erpAssetClass.findMany({
            where: { tenantId: ctx.tenantId, bookId: pack.bookId, code: { in: rows.map((r) => r.content.classCode) } }, select: { id: true, code: true }, take: 1_000,
        }),
        // An asset somebody else began, or one a crash left as a draft, goes on from there.
        existing: await db.fixedAsset.findMany({
            where: { tenantId: ctx.tenantId, commandId: { in: rows.map((r) => assetCommandId(r.id)) } }, select: { id: true, commandId: true, version: true, assetStatus: true }, take: 1_000,
        }),
    }));
    const classOf = new Map(classes.map((c) => [c.code, c.id]));
    const byCommand = new Map(existing.map((e) => [e.commandId, e]));
    const out: RowOutcome[] = [];
    for (const row of rows) {
        const classId = classOf.get(row.content.classCode);
        if (!classId) { out.push(heldFor(row, 'ERP_MIGRATION_ASSET_CLASS_UNKNOWN')); continue; }
        try {
            out.push(await bring(ctx, pack, openingPeriod, row, classId, byCommand.get(assetCommandId(row.id))));
        } catch (err) {
            const code = refusalCode(err);
            // The pack was withdrawn meanwhile, so no further row is tried.
            if (code === 'ERP_MIGRATION_NOT_SIGNED') throw err;
            out.push(heldFor(row, code));
        }
    }
    return out;
};
