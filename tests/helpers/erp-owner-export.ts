/**
 * What ERP's owner export gives an Owner by the restricted keys of their membership (#6956).
 * The privacy reviews of ERP look for their planted people and amounts in it.
 */
import type { RequestContext } from '@/app-layer/types';
import { exportModuleRecordsPage } from '@/app-layer/usecases/module-owner-export';
import { ERP_EXPORT_KINDS, ERP_EXPORT_NEEDS } from '@/lib/modules/erp/exports';

/** Every row of every kind that `owner` may take, with its kind, and the kinds refused. */
export async function exportedTo(owner: RequestContext): Promise<{ rows: Array<Record<string, unknown> & { kind: string }>; refused: string[] }> {
    const refused: string[] = [];
    const rows: Array<Record<string, unknown> & { kind: string }> = [];
    for (const kind of ERP_EXPORT_KINDS) {
        let cursor: string | null = null;
        do {
            try {
                const page = await exportModuleRecordsPage(owner, 'ERP', kind, cursor);
                rows.push(...page.rows.map((row) => ({ ...(row as Record<string, unknown>), kind })));
                cursor = page.nextCursor;
            } catch (err) {
                if ((err as { details?: { reason?: string } }).details?.reason !== 'MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS') throw err;
                refused.push(kind);
                cursor = null;
            }
        } while (cursor !== null);
    }
    return { rows, refused };
}

/** The text of all that an Owner without any of the keys may take, once every other kind has refused them; `holds` is a sort of record it has. */
export async function exportedWithoutKeys(owner: RequestContext, holds = 'book'): Promise<string> {
    const { rows, refused } = await exportedTo(owner);
    expect(refused).toEqual(Object.keys(ERP_EXPORT_NEEDS));
    const text = JSON.stringify(rows);
    // An export of nothing would prove nothing.
    expect(text).toContain(`"record":"${holds}"`);
    return text;
}
