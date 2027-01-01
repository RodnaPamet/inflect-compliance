/** The VIES checks of one number, read as the customer's sheet reads them (Inflect Business P30). */
import { VatChecks } from '@/app/t/[tenantSlug]/(app)/erp/_parties/VatChecks';
import { vatChecksPath, type VatChecksWire } from '@/lib/erp/checks/checks-ui';
import { useTenantSWR } from '@/lib/hooks/use-tenant-swr';
import type { RegistrationRow } from '@/lib/erp/parties-ui';

const REGISTRATION = { id: 'r1', registrationKind: 'VAT', countryCode: 'DE', registrationNumber: '123456789', validFrom: '2025-01-01', validTo: null } as unknown as RegistrationRow;

export function PartySheetChecks() {
    const read = useTenantSWR<VatChecksWire>(vatChecksPath('CUSTOMER', 'p1'));
    return <VatChecks registration={REGISTRATION} bookId="k1" today="2027-01-10" read={read.data} onChanged={() => undefined} />;
}
