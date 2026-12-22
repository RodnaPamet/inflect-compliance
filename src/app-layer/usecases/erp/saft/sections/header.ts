/** The head of every SAF-T file: who files it, for what (Inflect Business P19). */
import type { PrismaTx } from '@/lib/db-context';
import type { SaftProfile } from '@/lib/erp/saft/profile-rules';
import { writeHeader, type SaftSelection } from '@/lib/erp/saft/write-shared';
import type { SaftXmlWriter } from '@/lib/erp/saft/xml-writer';
import { watched, type SaftCompany } from '../company';
import { newestSaftProfileInTx } from '../profile';

/** The company's own details, or a finding that nobody gave them. */
export async function companyFacts(db: PrismaTx, c: SaftCompany): Promise<SaftProfile | null> {
    const stored = await newestSaftProfileInTx(db, c.tenantId, c.book.id);
    if (!stored) c.findings.block('PROFILE_MISSING');
    return stored?.profile ?? null;
}

export async function startFile(x: { readonly db: PrismaTx; readonly c: SaftCompany; readonly w: SaftXmlWriter; readonly createdOn: string }, selection: SaftSelection): Promise<void> {
    const { c, w, createdOn } = x;
    const profile = await companyFacts(x.db, c);
    if (!profile) return;
    w.begin();
    watched(c, w, 'Header', () => writeHeader(w, { createdOn, registrationNumber: c.book.taxpayerId, vatNumber: c.book.vatNumber, currency: c.currency, profile, selection }));
}
