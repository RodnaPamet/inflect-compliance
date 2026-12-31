/**
 * The purposes the database takes are the purposes the code has.
 *
 * Several migrations write the CHECK `StoredUpload_purpose_known`, and the last
 * to run decides it. Two branches that each add a purpose merge without a
 * conflict, and the later list then refuses the earlier one's uploads.
 */
import { STORED_UPLOAD_PURPOSES } from '@/lib/upload/stored-upload';
import { DB_AVAILABLE } from './db-helper';
import { prismaTestClient } from '../helpers/db';

(DB_AVAILABLE ? describe : describe.skip)('the purposes of an upload in pieces', () => {
    const prisma = prismaTestClient();
    afterAll(() => prisma.$disconnect());

    it('are the ones the database admits, no fewer and no more', async () => {
        const [check] = await prisma.$queryRaw<Array<{ body: string }>>`
            SELECT pg_get_constraintdef(oid) AS "body" FROM pg_constraint
            WHERE conname = 'StoredUpload_purpose_known' AND conrelid = '"StoredUpload"'::regclass`;
        const admitted = [...check.body.matchAll(/'([A-Z0-9_]+)'/g)].map((match) => match[1]);
        expect(admitted.sort()).toEqual([...STORED_UPLOAD_PURPOSES].sort());
    });
});
