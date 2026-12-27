/**
 * A workspace of an audit firm with one generated sales file on an accepted
 * request, and its import started as a person starts it.
 *
 *   tsx prepare.ts <csv|xlsx> <rows>   prints the dataset's id
 */
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream, createWriteStream, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { AuditDatasetStartSchema } from '@/app-layer/schemas/audit-dataset.schemas';
import { startImport } from '@/app-layer/usecases/audit-dataset-import';
import { prisma } from '@/lib/prisma';
import { getStorageProvider } from '@/lib/storage';

import { openWorkspace } from '../../tests/helpers/pieces-fixture';
import { buildZip } from '../../tests/helpers/zip-builder';
import { workbookEntries } from '../../tests/helpers/xlsx-parts';

const [kind, count] = [process.argv[2] as 'csv' | 'xlsx', Number(process.argv[3])];
const MIME = { csv: 'text/csv', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
const FIELDS = {
    itemCode: 'Код', onDate: 'Дата', quantity: 'Количество', unitCost: 'Себестойност', unitPrice: 'Цена', amount: 'Сума', costAmount: 'Стойност себестойност',
    itemName: 'Наименование', productGroup: 'Група', unit: 'Мярка', docNo: 'Документ',
};
const HEADERS = Object.values(FIELDS);

const day = (at: number) => new Date(Date.UTC(2025, 0, 1 + (at % 365)));
function line(at: number) {
    const item = (at * 7919) % 50_000;
    const [q, price, cost] = [(at % 9) + 1, 100 + (item % 9000), 60 + (item % 7000)];
    return {
        texts: [`ART-${String(item).padStart(6, '0')}`, `${item % 2 ? 'Болт с шестостенна глава М' : 'Hex head bolt M'}${item}`, `Група ${item % 120}`, 'бр.', `INV-${1_000_000 + at}`],
        day: day(at), numbers: [q, cost / 100, price / 100, (q * price) / 100, (q * cost) / 100],
    };
}

async function csv(file: string) {
    const out = createWriteStream(file);
    out.write(`${HEADERS.join(';')}\r\n`);
    const two = (n: number) => String(n).padStart(2, '0');
    for (let at = 0; at < count; ) {
        let text = '';
        for (const to = Math.min(count, at + 5000); at < to; at++) {
            const { texts: [code, ...rest], day: d, numbers: [q, ...money] } = line(at);
            text += `${[code, `${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.2025`, q, ...money.map((n) => n.toFixed(2).replace('.', ',')), ...rest].join(';')}\r\n`;
        }
        if (!out.write(text)) await once(out, 'drain');
    }
    out.end();
    await once(out, 'finish');
}

/** As Excel writes one: every text once in the shared list, days as numbers with a style. */
async function xlsx(file: string) {
    const place = new Map<string, number>();
    const shared = (text: string) => { if (!place.has(text)) place.set(text, place.size); return `<c t="s"><v>${place.get(text)}</v></c>`; };
    const rows = [`<row r="1">${HEADERS.map(shared).join('')}</row>`];
    for (let at = 0; at < count; at++) {
        const { texts: [code, ...rest], day: d, numbers } = line(at);
        rows.push(`<row r="${at + 2}">${shared(code)}<c s="1"><v>${d.getTime() / 86_400_000 + 25_569}</v></c>${numbers.map((n) => `<c><v>${n}</v></c>`).join('')}${rest.map(shared).join('')}</row>`);
    }
    const parts = workbookEntries({
        sheets: [{ name: 'Продажби', data: rows.join('') }],
        strings: [...place.keys()].map((text) => `<si><t>${text}</t></si>`).join(''),
        styles: '<cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>',
    });
    const out = createWriteStream(file);
    out.end(buildZip(parts.map((part) => ({ name: part.name, body: (part as { text: string }).text }))));
    await once(out, 'finish');
}

async function main() {
    const id = `gate${randomUUID().slice(0, 6)}`;
    const firm = await prisma.organization.create({ data: { name: id, slug: `${id}-firm`, productEdition: 'AUDIT' } });
    const workspace = await openWorkspace(prisma, id);
    await prisma.tenant.update({ where: { id }, data: { organizationId: firm.id } });
    const owner = await workspace.member('owner', 'OWNER');
    const sender = await workspace.member('sender', 'EDITOR');

    const dir = mkdtempSync(path.join(tmpdir(), 'gate-'));
    const file = path.join(dir, `sales.${kind}`);
    await (kind === 'csv' ? csv : xlsx)(file);
    const sizeBytes = statSync(file).size;
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
    const store = getStorageProvider();
    const pathKey = `tenants/${id}/${randomUUID()}.${kind}`;
    await store.write(pathKey, createReadStream(file), { mimeType: MIME[kind], maxSizeBytes: sizeBytes });
    rmSync(dir, { recursive: true });

    const by = { tenantId: id };
    const record = await prisma.fileRecord.create({ data: { ...by, pathKey, storageProvider: store.name, originalName: `sales.${kind}`, mimeType: MIME[kind], sizeBytes, sha256: hash.digest('hex'), status: 'STORED', uploadedByUserId: sender.userId } });
    const audit = await prisma.audit.create({ data: { ...by, title: 'FY 2025', status: 'IN_PROGRESS' } });
    const request = await prisma.auditEvidenceRequest.create({ data: { ...by, auditId: audit.id, number: 1, title: 'Sales', status: 'OPEN', openedAt: new Date(), openedByUserId: owner.userId, createdByUserId: owner.userId } });
    const item = await prisma.auditEvidenceRequestClientItem.create({ data: { ...by, requestId: request.id, kind: 'FILE', fileRecordId: record.id, title: record.originalName, addedByUserId: sender.userId } });
    const evidence = await prisma.evidence.create({ data: { ...by, title: 'Sales', type: 'FILE', fileRecordId: record.id } });
    await prisma.auditEvidenceRequestClientItem.update({ where: { id: item.id }, data: { promotedAt: new Date(), promotedEvidenceId: evidence.id } });
    await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'SUBMITTED', submittedAt: new Date(), submittedByUserId: sender.userId } });
    await prisma.auditEvidenceRequest.update({ where: { id: request.id }, data: { status: 'ACCEPTED', decidedAt: new Date(), decidedByUserId: owner.userId } });

    const dataset = await startImport(owner, AuditDatasetStartSchema.parse({
        itemId: item.id, datasetKind: 'SALES_LINES', label: 'Gate', periodStart: '2025-01-01', periodEnd: '2025-12-31', currency: 'EUR', vatBasis: 'EXCLUDED',
        mapping: Object.fromEntries(Object.entries(FIELDS).map(([field, header], i) => [field, { column: i + 1, header }])),
        reading: { headerLine: 1, ...(kind === 'csv' && { dayFormat: 'dd.mm.yyyy' }) },
    }));
    console.log(JSON.stringify({ dataset: dataset.id, tenant: id, bytes: sizeBytes }));
}
main().then(() => process.exit(0), (err) => { console.error(err); process.exit(1); });
