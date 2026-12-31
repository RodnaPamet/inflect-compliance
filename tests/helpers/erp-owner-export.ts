/**
 * What ERP's owner export gives an Owner whose membership holds none of the restricted keys
 * (#6956): the text of every kind that asks for none, once every other kind has refused them.
 * The privacy reviews of ERP look for their planted people and amounts in it.
 */
import type { RequestContext } from '@/app-layer/types';
import { exportModuleRecordsPage } from '@/app-layer/usecases/module-owner-export';
import { ERP_EXPORT_KINDS, ERP_EXPORT_NEEDS } from '@/lib/modules/erp/exports';

export async function exportedWithoutKeys(owner: RequestContext): Promise<string> {
    const refused: string[] = [];
    let text = '';
    for (const kind of ERP_EXPORT_KINDS) {
        let cursor: string | null = null;
        do {
            try {
                const page = await exportModuleRecordsPage(owner, 'ERP', kind, cursor);
                text += JSON.stringify(page.rows);
                cursor = page.nextCursor;
            } catch (err) {
                if ((err as { details?: { reason?: string } }).details?.reason !== 'MODULE_EXPORT_NEEDS_RESTRICTED_ACCESS') throw err;
                refused.push(kind);
                cursor = null;
            }
        } while (cursor !== null);
    }
    expect(refused).toEqual(Object.keys(ERP_EXPORT_NEEDS));
    // An export of nothing would prove nothing.
    expect(text).toContain('"record":"book"');
    return text;
}
