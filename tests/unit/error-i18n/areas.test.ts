/**
 * Which file of the error dictionary a sentence stands in, and how one is moved
 * there (#6712). That the real files hold to it: `coverage.test.ts`.
 */
import { areaOf, areasOf, placed, type AreaDictionaries } from '../../../scripts/error-i18n/areas';

const none: AreaDictionaries = { audit: {}, crm: {}, erp: {}, platform: {}, pm: {} };
const raised = (source: string, ...files: string[]) => ({ source, sites: files.map((file) => `${file}:1`) });

describe('the area of a source file', () => {
    it.each([
        ['src/app-layer/usecases/pm/cycle.ts', 'pm'],
        ['src/app/api/t/[tenantSlug]/erp/books/route.ts', 'erp'],
        ['src/lib/crm-money.ts', 'crm'],
        ['src/app-layer/usecases/audit-datasets.ts', 'audit'],
        ['src/app-layer/usecases/auditLog.ts', 'platform'],
        ['src/app-layer/usecases/task.ts', 'platform'],
        ['src/lib/rpm/limits.ts', 'platform'],
    ])('%s is of %s', (file, area) => expect(areaOf(file)).toBe(area));
});

describe('the files a sentence may stand in', () => {
    it('is the one of the area that raises it alone', () => {
        expect(areasOf(raised('a', 'src/x/pm/a.ts', 'src/x/pm/b.ts'))).toEqual(['pm']);
        expect(areasOf(raised('a', 'src/x/task.ts'))).toEqual(['platform']);
    });

    it('is any of theirs or the Platform’s, where several raise it', () => {
        expect(areasOf(raised('a', 'src/x/pm/a.ts', 'src/x/erp/b.ts'))).toEqual(['platform', 'erp', 'pm']);
    });
});

describe('putting translations into their files', () => {
    const sources = [raised('Of PM', 'src/x/pm/a.ts'), raised('Of two', 'src/x/pm/a.ts', 'src/x/crm/a.ts')];

    it('moves one that stands in the wrong file, and sorts', () => {
        const before = { ...none, crm: { 'Of PM': 'На PM', 'Of two': 'На два' }, pm: { Zero: 'Нула' } };
        const after = placed(before, sources);
        expect(after.crm).toEqual({ 'Of two': 'На два' });
        expect(Object.keys(after.pm)).toEqual(['Of PM', 'Zero']);
    });

    it('keeps one of several areas where it stands, and one that stood twice once', () => {
        expect(placed({ ...none, pm: { 'Of two': 'На два' } }, sources).pm).toEqual({ 'Of two': 'На два' });
        const twice = placed({ ...none, crm: { 'Of two': 'На два' }, pm: { 'Of two': 'На два' } }, sources);
        expect(twice).toEqual({ ...none, platform: { 'Of two': 'На два' } });
    });

    it('does not choose between two translations of one sentence', () => {
        const before = { ...none, crm: { 'Of two': 'На два' }, pm: { 'Of two': 'На двама' } };
        expect(() => placed(before, sources)).toThrow('"Of two" is translated twice, in crm.json and pm.json');
    });
});
