/** The years a period may be, held equal in the module, the request schema and the database. */
import { readFileSync } from 'fs';
import { join } from 'path';

import { ClientFileRetentionQuerySchema, SetClientFileRetentionSchema } from '@/app-layer/schemas/client-people.schemas';
import {
    CLIENT_FILE_RETENTION_MAX_YEARS,
    CLIENT_FILE_RETENTION_MIN_YEARS,
    CLIENT_FILE_RETENTION_YEARS,
    clientFileCutoff,
    clientFileDueAt,
} from '@/lib/client/file-retention';

const put = (years: unknown) => SetClientFileRetentionSchema.safeParse({ years, expectedYears: null }).success;

it('is a whole number from 1 to 15, or none', () => {
    const sql = readFileSync(join(__dirname, '../../prisma/migrations/20270223140000_client_file_retention/migration.sql'), 'utf8');
    const [, min, max] = /"clientFileRetentionYears" BETWEEN (\d+) AND (\d+)/.exec(sql) ?? [];
    expect([min, max].map(Number)).toEqual([CLIENT_FILE_RETENTION_MIN_YEARS, CLIENT_FILE_RETENTION_MAX_YEARS]);
    expect([CLIENT_FILE_RETENTION_YEARS[0], CLIENT_FILE_RETENTION_YEARS.at(-1), CLIENT_FILE_RETENTION_YEARS.length]).toEqual([1, 15, 15]);
    expect([null, 1, 15].map(put)).toEqual([true, true, true]);
    expect([0, 16, 2.5, '3', undefined].map(put)).toEqual([false, false, false, false, false]);
    expect(ClientFileRetentionQuerySchema.parse({ years: '3' })).toEqual({ years: 3 });
    expect(['0', '16', '3.5', 'x'].map((years) => ClientFileRetentionQuerySchema.safeParse({ years }).success)).toEqual([false, false, false, false]);
});

it('counts calendar years from the upload', () => {
    const uploaded = new Date('2024-03-01T10:00:00.000Z');
    const due = clientFileDueAt(uploaded, 3);
    expect(due).toEqual(new Date('2027-03-01T10:00:00.000Z'));
    expect(uploaded <= clientFileCutoff(due, 3)).toBe(true);
    expect(uploaded <= clientFileCutoff(new Date(due.getTime() - 1), 3)).toBe(false);
});
