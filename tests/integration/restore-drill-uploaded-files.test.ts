/**
 * What the restore drill reads of the uploaded files, run on a database: the
 * statement is lifted out of `deploy/restore-drill/remote.sh`. A size must come
 * out as the bucket prints it, a whole number of bytes, or every large file
 * would read as missing: the column is a double, and Postgres writes a large
 * one as `5.497558138881e+12`. What the drill does with the two lists is in
 * `tests/guards/restore-drill-workflow.test.ts`.
 */
import { randomUUID } from 'crypto';
import { readFileSync } from 'fs';
import path from 'path';

import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';
import { REPO_ROOT } from '../helpers/repo-files';
import { hashForLookup } from '@/lib/security/encryption';

const describeFn = DB_AVAILABLE ? describe : describe.skip;
const prisma = prismaTestClient();
const RUN = randomUUID().slice(0, 8);
const TENANT = `drillf-t-${RUN}`;
const USER = `drillf-u-${RUN}`;

const QUERY = readFileSync(path.join(REPO_ROOT, 'deploy/restore-drill/remote.sh'), 'utf8')
    .split("<<'SQL'")
    .map((part) => part.slice(part.indexOf('\n')).split(/^SQL$/m)[0])
    .find((sql) => sql.includes('"pathKey"'))!;

describeFn('the restore drill’s list of uploaded files', () => {
    beforeAll(async () => {
        await prisma.tenant.create({ data: { id: TENANT, name: TENANT, slug: TENANT } });
        await prisma.user.create({ data: { id: USER, email: `${USER}@example.test`, emailHash: hashForLookup(`${USER}@example.test`) } });
    });
    afterAll(async () => {
        await prisma.fileRecord.deleteMany({ where: { tenantId: TENANT } });
        await prisma.tenant.deleteMany({ where: { id: TENANT } });
        await prisma.user.deleteMany({ where: { id: USER } });
        await prisma.$disconnect();
    });

    it('gives each stored file’s name and its size in whole bytes, and leaves out a deleted one and one in the bucket', async () => {
        const record = (name: string, sizeBytes: number, more: object = {}) =>
            prisma.fileRecord.create({
                data: {
                    tenantId: TENANT, uploadedByUserId: USER, pathKey: `tenants/${TENANT}/${name}`, originalName: name,
                    mimeType: 'application/pdf', sha256: `${RUN}-${name}`, status: 'STORED', storageProvider: 'local', sizeBytes, ...more,
                },
            });
        await record('small.pdf', 3);
        await record('above-one-request.pdf', 30_000_000);
        await record('large.pdf', 5 * 1024 ** 4);
        await record('deleted.pdf', 4, { status: 'DELETED', deletedAt: new Date() });
        await record('in-the-bucket.pdf', 5, { storageProvider: 's3' });

        const rows = await prisma.$queryRawUnsafe<Array<Record<string, string>>>(QUERY);
        const ours = rows.map((r) => Object.values(r)[0]).filter((l) => l.includes(TENANT)).sort();
        expect(ours).toEqual([
            `tenants/${TENANT}/above-one-request.pdf\t30000000`,
            `tenants/${TENANT}/large.pdf\t5497558138880`,
            `tenants/${TENANT}/small.pdf\t3`,
        ]);
    });
});
