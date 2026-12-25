/**
 * Who may work with sick notes and certificates to НОИ, and what a refusal of
 * the database means here (Inflect Business P24.2).
 *
 * Every paper here says why somebody is away, so each act asks an employment
 * key and the medical one a person is given by name. The certificate's text
 * asks more: only the person a live mandate names reads it.
 */
import { runInTenantContext, runInTenantReadContext, type PrismaTx } from '@/lib/db-context';
import type { RequestContext } from '@/app-layer/types';
import { badRequest, ConflictError } from '@/lib/errors/types';
import { keyedChangeDigest } from '@/lib/security/encryption';
import { canonicalJson } from '@/lib/canonical-json';
import { sanitizePlainText } from '@/lib/security/sanitize';
import { invalidField } from '../payroll/setup';
import { assertErpHr, assertMedicalView, holdsHrKey, holdsMedicalView, type ErpHrKey } from '../policy';
import { asHrRefusal } from '../records';

/** Transactions here read one person's history and wait for the time lock. */
export const BENEFIT_TX = { timeout: 20_000, maxWait: 10_000 } as const;

export async function assertBenefits(ctx: RequestContext, key: Extract<ErpHrKey, 'view' | 'manage' | 'approve'>, entity: string, entityId = '-'): Promise<void> {
    await assertErpHr(ctx, key, entity, entityId);
    await assertMedicalView(ctx, entity, entityId);
}
/** What `assertBenefits` decides, for a `can` block. */
export const mayBenefits = (ctx: RequestContext, key: 'manage' | 'approve'): boolean => holdsHrKey(ctx, key) && holdsMedicalView(ctx);

const REFUSAL = /ERP_(?:BENEFIT|DECLARATION)_[A-Z_]+(?=:)/;

/** Turn a benefit guard's refusal into a 409 naming it, and leave every other error alone. */
export async function asBenefitRefusal<T>(write: () => Promise<T>): Promise<T> {
    try {
        return await asHrRefusal(write);
    } catch (err) {
        const reason = err instanceof Error && !(err instanceof ConflictError) ? REFUSAL.exec(err.message)?.[0] : undefined;
        if (reason === undefined) throw err;
        throw new ConflictError('The document or its certificate changed meanwhile. Read it again and repeat the change.', { reason });
    }
}

export const readBenefits = <T>(ctx: RequestContext, read: (db: PrismaTx) => Promise<T>): Promise<T> => runInTenantReadContext(ctx, read);
export const writeBenefits = <T>(ctx: RequestContext, write: (db: PrismaTx) => Promise<T>): Promise<T> =>
    asBenefitRefusal(() => runInTenantContext(ctx, write, BENEFIT_TX));

/**
 * A digest nobody without the deployment's key can test a guess against. Taken
 * over the value as JSON keeps it, so what is stored and read back gives the same one.
 */
export const benefitDigest = (use: string, value: unknown): string =>
    keyedChangeDigest(`erp-benefit:${use}`, canonicalJson(JSON.parse(JSON.stringify(value))));

/** One line a person typed; never blank unless it may be. */
export function requireText(value: string, field: string, min: number, max: number): string {
    const text = sanitizePlainText(value).replace(/\s+/g, ' ').trim();
    if (text.length < min || text.length > max) throw badRequest('This text is too short or too long.', invalidField(field));
    return text;
}
export function optionalText(value: string | null | undefined, field: string, max: number): string | null {
    return value === null || value === undefined || value.trim() === '' ? null : requireText(value, field, 1, max);
}

export const commandReused = () => new ConflictError('This command id was used for another change.', { reason: 'ERP_HR_COMMAND_REUSED' });
