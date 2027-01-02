/**
 * CRM's part of a one-person export (F4 step 4), reached only through
 * Platform's registry (`usecases/person-export-hooks.ts`) and CRM's declared
 * entry point `src/lib/modules/crm/person-export.ts`.
 *
 * It reads CRM's manifest (`src/lib/modules/crm/person-export-manifest.ts`)
 * with every record visible, a seller's private ones included: an access
 * request covers what the workspace holds, whoever owns the record in CRM.
 * A contact is also found by the keyed hashes of its address and number,
 * which is how consent, suppressions, mail and campaign deliveries name them.
 *
 * @module app-layer/usecases/crm/person-export
 */
import type { PrismaTx } from '@/lib/db-context';
import { collectPersonSection, type PersonIds } from '@/lib/dsar-person-export/collect';
import { CRM_PERSON_EXPORT_MANIFEST } from '@/lib/modules/crm/person-export-manifest';
import type { ModulePersonExporter } from '../person-export-types';

/** The keyed hashes a contact is found by elsewhere in CRM. */
async function keysOf(db: PrismaTx, tenantId: string, person: PersonIds): Promise<string[]> {
    if (!person.CRM_CONTACT) return [];
    const contact = await db.crmPerson.findFirst({
        where: { id: person.CRM_CONTACT, tenantId },
        select: { emailHash: true, phoneHash: true },
    });
    return [contact?.emailHash, contact?.phoneHash].filter((h): h is string => typeof h === 'string' && h.length > 0);
}

export const crmPersonExporter: ModulePersonExporter = {
    async read(db, tenantId, person) {
        return collectPersonSection(db, CRM_PERSON_EXPORT_MANIFEST, person, { tenantId, keyValues: await keysOf(db, tenantId, person) });
    },
};
