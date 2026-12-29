/**
 * Inflect Business P25.3c — CRM reads ERP's stock through ONE door, and the
 * door only opens inwards.
 *
 * CRM's sellers hold no ERP key and ERP's rows sit behind its row policy, so
 * the Platform's registry (`src/lib/modules/stock-read.ts`) builds a context
 * that holds ERP for ONE transaction, which the database makes READ ONLY, and
 * checks both modules on every call. A second place doing the same would be a
 * second way round the module gate, and a writable one would let CRM move
 * ERP's stock, which is how goods sold once are taken off the shelf twice.
 * This guard holds the shape:
 *
 *   - only CRM's stock adapter imports the registry, and only the registry
 *     names ERP's reader, which is the only caller of ERP's read usecase;
 *   - the widened context is built by one unexported function, used once, and
 *     its transaction turns READ ONLY before anything is read;
 *   - ERP's read usecase calls no writer;
 *   - the brake is a literal in a module of its own, not something a setting
 *     or an environment can turn.
 *
 * The behaviour is in `tests/integration/crm-erp-stock.test.ts`.
 */
import * as fs from 'node:fs';
import { repoFiles, repoRelative } from '../helpers/repo-files';
import { codeOf, functionBodyOf } from '../helpers/source-blocks';

const REGISTRY = 'src/lib/modules/stock-read.ts';
const ERP_READER = 'src/lib/modules/erp/stock-read.ts';
const ERP_USECASE = 'src/app-layer/usecases/erp/stock-provider-read.ts';
const BRAKE = 'src/lib/crm/stock/inventory-provider-brake.ts';

const sources = repoFiles({ under: 'src', extensions: ['.ts', '.tsx'] })
    .map(repoRelative)
    .map((rel) => ({ rel, code: codeOf(fs.readFileSync(rel, 'utf8')) }));
const codeAt = (rel: string): string => sources.find((s) => s.rel === rel)?.code ?? '';
/** Files naming a module path in any import form: static, dynamic or a require. */
const naming = (path: RegExp): string[] => sources.filter((s) => path.test(s.code)).map((s) => s.rel).sort();

describe('CRM reading ERP’s stock', () => {
    it('finds the files it judges', () => {
        for (const rel of [REGISTRY, ERP_READER, ERP_USECASE, BRAKE]) expect(codeAt(rel).length).toBeGreaterThan(0);
    });

    it('goes through the registry, which only CRM’s stock adapter imports', () => {
        expect(naming(/['"]@\/lib\/modules\/stock-read['"]/)).toEqual(['src/lib/crm/stock/inventory-provider.ts', 'src/lib/crm/stock/resolve.ts']);
        expect(sources.filter((s) => /^src\/lib\/modules\//.test(s.rel) && /['"]\.{1,2}\/stock-read['"]/.test(s.code)).map((s) => s.rel)).toEqual([]);
    });

    it('is the only path to ERP’s reader, and the reader the only path to its usecase', () => {
        expect(naming(/\bERP_STOCK_READER\b/)).toEqual([ERP_READER, REGISTRY].sort());
        expect(naming(/\/stock-provider-read['"]/)).toEqual([ERP_READER]);
    });

    it('widens the context in one unexported function, for one read-only transaction', () => {
        const registry = codeAt(REGISTRY);
        expect(functionBodyOf(registry, 'stockReadContext')).toMatch(/heldModules:\s*\[keeper\],\s*readOnlyModules:\s*\[keeper\]/);
        expect(registry).not.toMatch(/export\s+function\s+stockReadContext/);
        // The declaration, and one call.
        expect([...registry.matchAll(/stockReadContext\(/g)]).toHaveLength(2);
        expect([...registry.matchAll(/runInTenantContext\(/g)]).toHaveLength(1);
        expect(registry).toMatch(/runInTenantContext\(stockReadContext\(ctx, keeper\), async \(db\) => \{\s*await db\.\$executeRaw`SET TRANSACTION READ ONLY`;/);
        // Both modules are asked for on the way into every read.
        expect(functionBodyOf(registry, 'moduleStockReaderFor')).toMatch(/!\(await mayReadModuleStock\(ctx\.tenantId, reading, keeper\)\)\) return \{ held: false \}/);
    });

    it('writes nothing on ERP’s side', () => {
        for (const rel of [ERP_READER, ERP_USECASE]) {
            expect(codeAt(rel)).not.toMatch(/\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(|\$executeRaw|postStockMovementInTx|\b(INSERT|UPDATE|DELETE)\b/);
        }
    });

    it('has a brake that is a literal in a module importing nothing', () => {
        const brake = codeAt(BRAKE);
        expect(brake).toMatch(/export const CRM_ERP_STOCK_PROVIDER_ACTIVE: boolean = (true|false);/);
        expect(brake).not.toMatch(/\bimport\b|process\.env|\benv\./);
    });
});
