/** What a change after the certificate is worked out from (P32.1): a certificate НОИ holds, or nothing. */
import type { RequestContext } from '@/app-layer/types';
import { changeIn, needsCertificate, workOutChangeInTx } from '@/app-layer/usecases/erp/hr/benefits/change-records';
import type { ChangeRecord, DocumentRecord } from '@/app-layer/usecases/erp/hr/benefits/document-records';
import type { PrismaTx } from '@/lib/db-context';
import { makeRequestContext } from '../../../helpers/make-context';

const ctx: RequestContext = makeRequestContext('ADMIN', { tenantId: 't1' });
const change = { id: 'c1', details: { kinds: ['OTHER'] } } as unknown as ChangeRecord;
const paper = (certificates: unknown[]) => ({ id: 'd1', employmentId: 'e1', changes: [change], certificates }) as unknown as DocumentRecord;

describe('a change after the certificate', () => {
    it('is found in its own document only', () => {
        expect(changeIn(paper([]), 'c1')).toBe(change);
        expect(() => changeIn(paper([]), 'c2')).toThrow('Change not found.');
    });

    it('is not worked out before НОИ accepted a certificate, and reads nothing to say so', async () => {
        const db = new Proxy({}, { get: () => { throw new Error('nothing may be read'); } }) as PrismaTx;
        const refused = { details: { reason: 'ERP_BENEFIT_CHANGE_NEEDS_CERTIFICATE' } };
        await expect(workOutChangeInTx(db, ctx, paper([]), change)).rejects.toMatchObject(refused);
        expect(needsCertificate()).toMatchObject(refused);
    });
});
