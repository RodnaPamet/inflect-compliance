/**
 * CRM's quote settings (Inflect Business P06.1): who sells, as printed on
 * every quote, the defaults a new revision starts from, and (P06.2) when a
 * revision needs a commercial approval. One row per
 * workspace, made on first use. Every CRM user reads them (a quote names its
 * seller); a sales manager (`crm.team_manage`) changes them, and the approval
 * limits only in person, because they decide when an approval, itself never a
 * key's, is needed. A change never
 * moves a revision already written: each revision copies the seller when it
 * is written.
 */
import type { Prisma } from '@prisma/client';
import type { RequestContext } from '@/app-layer/types';
import { runInTenantContext, type PrismaTx } from '@/lib/db-context';
import { logEvent } from '@/app-layer/events/audit';
import { badRequest, forbidden, internal } from '@/lib/errors/types';
import { formatBpAsPercent } from '@/lib/crm/quote-pricing';
import type { QuoteSellerSnapshot } from '@/lib/crm/quote-content';
import { assertCrm, recordDenial } from './policy';
import { staleVersion } from './records';
import { percentField, quoteText } from './quote-values';

export const CRM_SELLER_LIMITS = {
    legalName: 200,
    address: 500,
    companyNumber: 40,
    vatNumber: 40,
    contactEmail: 200,
    contactPhone: 60,
} as const;

const settingsSelect = {
    sellerJson: true,
    defaultValidityDays: true,
    defaultTaxRateBp: true,
    approvalDiscountBp: true,
    approvalForCustomLines: true,
    version: true,
    updatedAt: true,
} as const;

type SettingsRow = Prisma.CrmQuoteSettingsGetPayload<{ select: typeof settingsSelect }>;

export interface CrmQuoteSettingsView {
    /** The seller, every member present; `legalName` empty until a manager sets it. */
    seller: QuoteSellerSnapshot;
    /** Whether a quote can be written: the seller has a legal name. */
    sellerComplete: boolean;
    defaultValidityDays: number;
    defaultTaxRateBp: number;
    defaultTaxRatePercent: string;
    /** P06.2: a discount above this needs an approval (`quoteApprovalRequirement`). */
    approvalDiscountBp: number;
    approvalDiscountPercent: string;
    /** P06.2: whether a line of its own needs an approval. */
    approvalForCustomLines: boolean;
    version: number;
    updatedAt: Date;
}

/** The stored seller, read defensively: an unknown member is dropped, a missing one is empty. */
export function sellerOf(json: Prisma.JsonValue): QuoteSellerSnapshot {
    const o = (json && typeof json === 'object' && !Array.isArray(json) ? json : {}) as Record<string, unknown>;
    const s = (k: string): string | null => (typeof o[k] === 'string' && (o[k] as string).length > 0 ? (o[k] as string) : null);
    return {
        legalName: s('legalName') ?? '',
        address: s('address'),
        companyNumber: s('companyNumber'),
        vatNumber: s('vatNumber'),
        contactEmail: s('contactEmail'),
        contactPhone: s('contactPhone'),
    };
}

function toView(row: SettingsRow): CrmQuoteSettingsView {
    const seller = sellerOf(row.sellerJson);
    return {
        seller,
        sellerComplete: seller.legalName.length > 0,
        defaultValidityDays: row.defaultValidityDays,
        defaultTaxRateBp: row.defaultTaxRateBp,
        defaultTaxRatePercent: formatBpAsPercent(row.defaultTaxRateBp),
        approvalDiscountBp: row.approvalDiscountBp,
        approvalDiscountPercent: formatBpAsPercent(row.approvalDiscountBp),
        approvalForCustomLines: row.approvalForCustomLines,
        version: row.version,
        updatedAt: row.updatedAt,
    };
}

/** The workspace's settings row, made on first use. */
export async function ensureQuoteSettingsInTx(db: PrismaTx, ctx: RequestContext): Promise<SettingsRow> {
    await db.crmQuoteSettings.createMany({ data: [{ tenantId: ctx.tenantId }], skipDuplicates: true });
    const row = await db.crmQuoteSettings.findFirst({ where: { tenantId: ctx.tenantId }, select: settingsSelect });
    if (!row) throw internal('CRM quote settings missing after their insert');
    return row;
}

export async function getCrmQuoteSettings(ctx: RequestContext): Promise<CrmQuoteSettingsView> {
    await assertCrm(ctx, 'view', 'CrmQuoteSettings');
    return runInTenantContext(ctx, async (db) => toView(await ensureQuoteSettingsInTx(db, ctx)));
}

export interface UpdateCrmQuoteSettingsInput {
    expectedVersion: number;
    seller?: Partial<Record<keyof QuoteSellerSnapshot, string | null>>;
    defaultValidityDays?: number;
    /** Percentage text (`"20"`). */
    defaultTaxRatePercent?: string;
    /** Percentage text: a discount above it needs an approval (P06.2). */
    approvalDiscountPercent?: string;
    approvalForCustomLines?: boolean;
}

/** A sales manager sets the seller and the defaults. */
export async function updateCrmQuoteSettings(
    ctx: RequestContext,
    input: UpdateCrmQuoteSettingsInput,
): Promise<CrmQuoteSettingsView> {
    await assertCrm(ctx, 'team_manage', 'CrmQuoteSettings');
    const movesLimits = input.approvalDiscountPercent !== undefined || input.approvalForCustomLines !== undefined;
    if (movesLimits && (ctx.apiKeyId || !ctx.userId)) {
        await recordDenial(ctx, 'CrmQuoteSettings', ctx.tenantId, 'CRM_QUOTE_LIMITS_NEED_A_PERSON');
        throw forbidden('The quote approval limits are changed by a person, not a key.', { reason: 'CRM_QUOTE_LIMITS_NEED_A_PERSON' });
    }
    if (input.defaultValidityDays !== undefined
        && (!Number.isInteger(input.defaultValidityDays) || input.defaultValidityDays < 1 || input.defaultValidityDays > 365)) {
        throw badRequest('An offer stands for 1 to 365 days.', { reason: 'CRM_QUOTE_VALIDITY_INVALID' });
    }
    const taxRateBp = input.defaultTaxRatePercent !== undefined
        ? percentField(input.defaultTaxRatePercent, 'defaultTaxRatePercent')
        : undefined;
    const approvalDiscountBp = input.approvalDiscountPercent !== undefined
        ? percentField(input.approvalDiscountPercent, 'approvalDiscountPercent')
        : undefined;
    return runInTenantContext(ctx, async (db) => {
        const before = await ensureQuoteSettingsInTx(db, ctx);
        const data: Prisma.CrmQuoteSettingsUpdateManyMutationInput = {};
        const changed: string[] = [];
        if (input.seller !== undefined) {
            const seller: QuoteSellerSnapshot = { ...sellerOf(before.sellerJson) };
            for (const key of Object.keys(CRM_SELLER_LIMITS) as Array<keyof QuoteSellerSnapshot>) {
                if (!(key in input.seller)) continue;
                const text = quoteText(input.seller[key], CRM_SELLER_LIMITS[key], `seller.${key}`);
                if (key === 'legalName') seller.legalName = text ?? '';
                else seller[key] = text;
                changed.push(`seller.${key}`);
            }
            data.sellerJson = { ...seller } as Prisma.InputJsonObject;
        }
        if (input.defaultValidityDays !== undefined) {
            data.defaultValidityDays = input.defaultValidityDays;
            changed.push('defaultValidityDays');
        }
        if (taxRateBp !== undefined) {
            data.defaultTaxRateBp = taxRateBp;
            changed.push('defaultTaxRateBp');
        }
        if (approvalDiscountBp !== undefined) {
            data.approvalDiscountBp = approvalDiscountBp;
            changed.push('approvalDiscountBp');
        }
        if (input.approvalForCustomLines !== undefined) {
            data.approvalForCustomLines = input.approvalForCustomLines;
            changed.push('approvalForCustomLines');
        }
        const moved = await db.crmQuoteSettings.updateMany({
            where: { tenantId: ctx.tenantId, version: input.expectedVersion },
            data: { ...data, version: { increment: 1 }, updatedByUserId: ctx.userId ?? null },
        });
        if (moved.count === 0) throw staleVersion('CrmQuoteSettings', before.version);
        await logEvent(db, ctx, {
            action: 'CRM_QUOTE_SETTINGS_UPDATED',
            entityType: 'CrmQuoteSettings',
            entityId: ctx.tenantId,
            details: 'Quote settings updated',
            detailsJson: {
                category: 'custom',
                event: 'crm_quote_settings_updated',
                changedFields: changed,
                // The approval limits are a control: their values are recorded, not just their names.
                ...(approvalDiscountBp !== undefined ? { approvalDiscountBp } : {}),
                ...(input.approvalForCustomLines !== undefined ? { approvalForCustomLines: input.approvalForCustomLines } : {}),
            },
        });
        return toView(await ensureQuoteSettingsInTx(db, ctx));
    });
}
