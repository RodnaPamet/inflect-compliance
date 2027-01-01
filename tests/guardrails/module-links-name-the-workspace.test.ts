/**
 * A link between two records of one module names the workspace on both sides.
 *
 * WHY THIS EXISTS
 * ───────────────
 * Every CRM, ERP and audit-module record carries its workspace in `tenantId`.
 * A foreign key on the target's id alone lets the database accept a row of one
 * workspace that points at a record of another; only the application's own
 * `tenantId` filters would stand in the way. A key on ("tenantId", <id>)
 * against the target's ("tenantId", "id") refuses such a row in the database,
 * whatever the code does, which is how CRM's and the audit module's links were
 * always written. ERP's are written so too since migration
 * `20270405110000_erp_links_name_the_workspace`.
 *
 * So, for every foreign-key-holding relation of a CRM or ERP model to a model
 * of the same module, where both carry `tenantId`: the key's columns include
 * `tenantId`. There is no allowlist; a link that must not name the workspace
 * is a decision recorded here first.
 */
import { parseSchemaModels, type SchemaModel } from '../helpers/prisma-schema-models';
import { modelOwnership, type ModelOwnership } from '../helpers/module-boundaries';

const JUDGED_MODULES = ['CRM', 'ERP'] as const;

interface Breach {
    readonly link: string;
}

function linksWithoutWorkspace(
    models: readonly SchemaModel[],
    ownership: ReadonlyMap<string, ModelOwnership>,
): Breach[] {
    const byName = new Map(models.map((m) => [m.name, m]));
    const out: Breach[] = [];
    for (const model of models) {
        const owner = ownership.get(model.name)?.owner;
        if (!owner || !(JUDGED_MODULES as readonly string[]).includes(owner)) continue;
        if (!model.scalarFieldNames.includes('tenantId')) continue;
        for (const rel of model.relations) {
            const target = byName.get(rel.target);
            if (!target || ownership.get(target.name)?.owner !== owner) continue;
            if (!target.scalarFieldNames.includes('tenantId')) continue;
            if (!rel.fields.includes('tenantId')) out.push({ link: `${model.name}.${rel.field}` });
        }
    }
    return out;
}

const models = parseSchemaModels();
const ownership = modelOwnership();

describe('module links name the workspace', () => {
    it('reads a real population of module links', () => {
        const judged = models.filter((m) => {
            const owner = ownership.get(m.name)?.owner;
            return owner === 'ERP' || owner === 'CRM';
        });
        const links = judged.flatMap((m) =>
            m.relations.filter((r) => ownership.get(r.target)?.owner === ownership.get(m.name)?.owner),
        );
        expect(judged.length).toBeGreaterThan(100);
        expect(links.length).toBeGreaterThan(250);
    });

    it('every CRM and ERP link to its own module includes tenantId', () => {
        expect(linksWithoutWorkspace(models, ownership)).toEqual([]);
    });

    it('a link on the id alone is caught', () => {
        const mk = (name: string, relations: SchemaModel['relations']): SchemaModel => ({
                name,
                tableName: name,
                fields: [],
                scalarFieldNames: ['id', 'tenantId', 'otherId'],
                blockIndexes: [],
                blockUniques: [],
                blockId: null,
                fieldIdName: 'id',
                fieldUniqueNames: [],
                relationFkFieldGroups: relations.map((r) => r.fields),
                relations,
                hasField: (field: string) => ['id', 'tenantId', 'otherId'].includes(field),
            });
        const fixture = [
            mk('ErpA', [{ field: 'other', target: 'ErpB', fields: ['otherId'], onDelete: 'Cascade' }]),
            mk('ErpB', []),
            mk('ErpC', [{ field: 'other', target: 'ErpB', fields: ['tenantId', 'otherId'], onDelete: 'Cascade' }]),
        ];
        const owners = new Map<string, ModelOwnership>(fixture.map((m) => [m.name, { owner: 'ERP', shared: [] }]));
        expect(linksWithoutWorkspace(fixture, owners)).toEqual([{ link: 'ErpA.other' }]);
    });
});
