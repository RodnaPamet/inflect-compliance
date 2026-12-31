/**
 * Islestone module 8.3a: every table and every column of the PM module is either in the
 * module's export or named, with the reason, in `src/lib/pm/export/left-out.ts`. How the
 * shapes are held against the schema is in `tests/helpers/export-coverage.ts`.
 */
import * as fs from 'node:fs';

import { PM_EXPORT_KINDS } from '@/lib/modules/pm/exports';
import { COLUMNS_LEFT_OUT, COLUMNS_LEFT_OUT_EVERYWHERE, MODELS_LEFT_OUT } from '@/lib/pm/export/left-out';
import * as shapes from '@/lib/pm/export/shapes';

import { exportCoverage } from '../helpers/export-coverage';

const READER = 'src/app-layer/usecases/pm/owner-export.ts';

const coverage = exportCoverage({
    shapesFile: 'src/lib/pm/export/shapes.ts',
    shapes,
    own: (model) => model.database === 'pm',
    leftOut: { models: MODELS_LEFT_OUT, columnsEverywhere: COLUMNS_LEFT_OUT_EVERYWHERE, columns: COLUMNS_LEFT_OUT },
});

describe('the PM module export against the schema', () => {
    it('finds the schema, the shapes and what they read', () => {
        expect(coverage.models.length).toBeGreaterThan(100);
        expect(coverage.roots.length).toBeGreaterThan(45);
        expect(coverage.exported.get('WorkItem')!.has('description')).toBe(true);
        expect(coverage.exported.get('ChecklistCheck')!.has('guidanceText')).toBe(true);
    });

    it('has every model of the module in the export or left out with a reason, never both', () => {
        expect(coverage.modelFaults()).toEqual({ undecided: [], both: [], gone: [] });
        for (const reason of Object.values(MODELS_LEFT_OUT)) expect(reason.length).toBeGreaterThan(15);
    });

    it('has every column of an exported model in the export or left out with a reason, never both', () => {
        expect(coverage.columnFaults()).toEqual({ undecided: [], both: [], gone: [] });
    });

    it('exports no column that holds a secret, a token or a key of the store', () => {
        const found = coverage.columnsLike(/token(?!Budget)|secret|credential|storageKey|previewKey|thumbnailKey|yjsState|addressHash|dedupeHash|keyHash|publicId/i);
        // A figure, not a token.
        expect(found.filter((c) => c !== 'Project.agentMonthlyTokenBudget')).toEqual([]);
    });

    it('writes a date without a time as a date, whichever model it is in', () => {
        expect(coverage.dateFaults(shapes.DATE_ONLY)).toEqual([]);
    });

    it('reads every shape, and only through the shapes', () => {
        const reader = fs.readFileSync(READER, 'utf8');
        expect(coverage.roots.map((r) => r.shape).filter((shape) => !reader.includes(`shapes.${shape}`))).toEqual([]);
        expect(new Set(PM_EXPORT_KINDS).size).toBe(PM_EXPORT_KINDS.length);
    });
});
