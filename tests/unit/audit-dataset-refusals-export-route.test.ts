/**
 * The refused rows as a file (Infleqt Audit 6b): Excel is told the encoding in
 * every language, because the client's own values in it are Cyrillic.
 */
const getTenantCtx = jest.fn();
jest.mock('@/app-layer/context', () => ({ getTenantCtx: () => getTenantCtx() }));
jest.mock('@/app-layer/usecases/audit-dataset-import', () => ({ exportDatasetRefusals: jest.fn(async () => ({ rows: [['Row', 'Value'], ['7', 'март']] })) }));

import { NextRequest } from 'next/server';
import { GET } from '@/app/api/t/[tenantSlug]/audits/datasets/[datasetId]/refusals/export/route';
import { getPermissionsForRole } from '@/lib/permissions';

it.each(['en', 'bg'])('begins with the byte-order mark, in %s', async (locale) => {
    getTenantCtx.mockResolvedValue({ requestId: 'r', userId: 'u', tenantId: 't', tenantSlug: 'acme', role: 'ADMIN', permissions: { canRead: true, canWrite: true, canAdmin: true, canAudit: true, canExport: true }, appPermissions: getPermissionsForRole('ADMIN') });
    const req = new NextRequest('http://localhost/api/t/acme/audits/datasets/d-1/refusals/export', { headers: { cookie: `inflect_locale=${locale}` } });
    const res = await GET(req, { params: Promise.resolve({ tenantSlug: 'acme', datasetId: 'd-1' }) });
    expect(res.status).toBe(200);
    const bytes = Buffer.from(await res.arrayBuffer());
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    expect(bytes.toString()).toContain('март');
});
