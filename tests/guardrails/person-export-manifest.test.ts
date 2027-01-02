/**
 * Every column that can name a person is classified for the one-person export
 * (F4 step 2), in the manifest of the module that owns its model.
 *
 * The export reads its population from these manifests, so a model missing
 * from them is a record the export would leave out while saying it was
 * complete. This guard derives the population from the schema: a foreign key
 * to `User`, `Employee` or `CrmPerson`; a `String` column whose name ends in
 * `UserId`, `EmployeeId` or `PersonId` (or is `userId`, `employeeId`,
 * `personId`); and a keyed hash the person-column list names. It fails on an
 * unlisted model, an unlisted column that is not a stamp, a manifest entry
 * nothing in the schema matches, an entry in another owner's manifest, and a
 * `leftOut` with no reason. It has no allowlist: a decision goes in a manifest.
 */
import { parseSchemaModels } from '../helpers/prisma-schema-models';
import { modelsBySchemaFile, readOwnershipMap, type Module } from '../helpers/module-ownership';
import { PERSON_COLUMNS } from '@/lib/security/person-columns';
import { STAMP_COLUMN, type PersonExportManifest } from '@/lib/dsar-person-export/manifest-types';
import { PLATFORM_PERSON_EXPORT_MANIFEST } from '@/lib/dsar-person-export/platform-manifest';
import { CRM_PERSON_EXPORT_MANIFEST } from '@/lib/modules/crm/person-export-manifest';
import { ERP_PERSON_EXPORT_MANIFEST } from '@/lib/modules/erp/person-export-manifest';
import { PM_PERSON_EXPORT_MANIFEST } from '@/lib/modules/pm/person-export-manifest';

/** Which manifest answers for each owner. Platform's also holds GRC and Audit, the legacy product. */
const MANIFEST_OF: Readonly<Record<Module, { name: string; manifest: PersonExportManifest }>> = {
    PLATFORM: { name: 'platform', manifest: PLATFORM_PERSON_EXPORT_MANIFEST },
    GRC: { name: 'platform', manifest: PLATFORM_PERSON_EXPORT_MANIFEST },
    AUDIT: { name: 'platform', manifest: PLATFORM_PERSON_EXPORT_MANIFEST },
    CRM: { name: 'crm', manifest: CRM_PERSON_EXPORT_MANIFEST },
    ERP: { name: 'erp', manifest: ERP_PERSON_EXPORT_MANIFEST },
    PM: { name: 'pm', manifest: PM_PERSON_EXPORT_MANIFEST },
};

const PERSON_MODELS = new Set(['User', 'Employee', 'CrmPerson']);
const PERSON_ID_NAME = /(?:UserId|EmployeeId|PersonId)$/;
const PLAIN_ID_NAMES = new Set(['userId', 'employeeId', 'personId']);

const map = readOwnershipMap();
const fileOf = new Map<string, string>();
for (const [file, models] of modelsBySchemaFile()) for (const m of models) fileOf.set(m, file);
const ownerOf = (model: string): Module => map.modelOverrides[model]?.owner ?? map.schemaFiles[fileOf.get(model) ?? ''];

/** Model to the person columns the schema has. */
function population(): Map<string, Set<string>> {
    const out = new Map<string, Set<string>>();
    for (const m of parseSchemaModels()) {
        const keys = new Set<string>();
        for (const r of m.relations) if (PERSON_MODELS.has(r.target)) for (const f of r.fields) if (f !== 'tenantId') keys.add(f);
        const cols = new Set<string>();
        for (const f of m.fields) {
            if (f.type === 'String' && (keys.has(f.name) || PERSON_ID_NAME.test(f.name) || PLAIN_ID_NAMES.has(f.name))) cols.add(f.name);
        }
        for (const c of PERSON_COLUMNS[m.name] ?? []) if (c.endsWith('Hash')) cols.add(c);
        if (cols.size > 0) out.set(m.name, cols);
    }
    return out;
}

const found = population();
const models = new Map(parseSchemaModels().map((m) => [m.name, m]));
const manifests = [...new Set(Object.values(MANIFEST_OF))];

it('finds the person columns of the schema', () => {
    expect(found.size).toBeGreaterThan(400);
});

it('lists every model with a person column in its owner\'s manifest', () => {
    const missing = [...found.keys()]
        .filter((m) => !(m in MANIFEST_OF[ownerOf(m)].manifest))
        .map((m) => `${m} (${MANIFEST_OF[ownerOf(m)].name})`);
    expect(missing).toEqual([]);
});

it('decides every person column that is not a stamp', () => {
    const undecided: string[] = [];
    for (const [m, cols] of found) {
        const entry = MANIFEST_OF[ownerOf(m)].manifest[m] ?? {};
        for (const c of cols) if (!STAMP_COLUMN.test(c) && !(c in entry)) undecided.push(`${m}.${c}`);
    }
    expect(undecided).toEqual([]);
});

it('names nothing the schema does not have, and each model in one manifest, its owner\'s', () => {
    const stale: string[] = [];
    for (const { name, manifest } of manifests) {
        for (const [m, entry] of Object.entries(manifest)) {
            const cols = found.get(m);
            const fields = new Set(models.get(m)?.fields.map((f) => f.name) ?? []);
            const onlyVia = Object.values(entry).every((use) => typeof use === 'object' && 'via' in use);
            if (!cols && !(onlyVia && models.has(m))) stale.push(`${name}: ${m}`);
            else if (MANIFEST_OF[ownerOf(m)].name !== name) stale.push(`${name}: ${m} belongs in ${MANIFEST_OF[ownerOf(m)].name}`);
            for (const [c, use] of Object.entries(entry)) {
                // A `via` column names a row of another model of the same manifest.
                if (typeof use === 'object' && 'via' in use) {
                    if (!fields.has(c) || !(use.via in manifest)) stale.push(`${name}: ${m}.${c} via ${use.via}`);
                } else if (!cols?.has(c)) stale.push(`${name}: ${m}.${c}`);
            }
        }
    }
    expect(stale).toEqual([]);
});

it('gives every column left out its reason', () => {
    const bare: string[] = [];
    for (const { name, manifest } of manifests) {
        for (const [m, entry] of Object.entries(manifest)) {
            for (const [c, use] of Object.entries(entry)) {
                if (typeof use === 'object' && 'leftOut' in use && use.leftOut.trim().length < 20) bare.push(`${name}: ${m}.${c}`);
            }
        }
    }
    expect(bare).toEqual([]);
});
