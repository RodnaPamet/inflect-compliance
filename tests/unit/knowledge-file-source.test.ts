/**
 * Evidence files in the knowledge index (document parsing Phase 2): what holds
 * the parser revision to the image the deployment runs, the nightly window the
 * file runs are delayed into, and that nothing is enqueued with no parser.
 */
const queued: Array<{ name: string; payload: Record<string, unknown>; opts?: Record<string, unknown> }> = [];
jest.mock('@/app-layer/jobs/queue', () => ({
    enqueue: jest.fn(async (name: string, payload: Record<string, unknown>, opts?: Record<string, unknown>) => {
        queued.push({ name, payload, opts });
        return { id: `job-${queued.length}` };
    }),
}));

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
    enqueueKnowledgeIndexForFiles,
    parserWindowDelayMs,
    PARSER_WINDOW_END_MINUTE,
    PARSER_WINDOW_START_MINUTE,
} from '@/app-layer/jobs/knowledge-index-enqueue';
import { deploymentParserRevision, DOCLING_SERVE_VERSION, TABLE_STITCH_REVISION } from '@/lib/ai/parsing';


describe('the parser revision names the release the deployment runs', () => {
    it('DOCLING_SERVE_VERSION is the tag production Compose and the Parse fidelity workflow pin', () => {
        // Every pinned docling-serve image names exactly this release.
        const pinned = (text: string) => [...text.matchAll(/docling-serve-cpu:v([0-9.]+)@sha256:/g)].map((m) => m[1]);
        const compose = pinned(readFileSync(join(__dirname, '../../deploy/docker-compose.prod.yml'), 'utf8'));
        const workflow = pinned(readFileSync(join(__dirname, '../../.github/workflows/parse-fidelity.yml'), 'utf8'));
        expect(compose.length).toBeGreaterThan(0);
        expect(workflow.length).toBeGreaterThan(0);
        expect(new Set([...compose, ...workflow])).toEqual(new Set([DOCLING_SERVE_VERSION]));
    });

    it('is null with no parser configured, and names backend, version and stitch rule with one', () => {
        const saved = process.env.DOC_PARSER_BASE_URL;
        try {
            delete process.env.DOC_PARSER_BASE_URL;
            expect(deploymentParserRevision()).toBeNull();
            process.env.DOC_PARSER_BASE_URL = 'http://docling:5001';
            expect(deploymentParserRevision()).toBe(`docling-serve@${DOCLING_SERVE_VERSION}+${TABLE_STITCH_REVISION}`);
        } finally {
            if (saved === undefined) delete process.env.DOC_PARSER_BASE_URL;
            else process.env.DOC_PARSER_BASE_URL = saved;
        }
    });
});

describe('parserWindowDelayMs', () => {
    const at = (h: number, m: number) => new Date(Date.UTC(2026, 11, 4, h, m));

    it('is 0 inside the window', () => {
        expect(PARSER_WINDOW_START_MINUTE).toBe(30);
        expect(PARSER_WINDOW_END_MINUTE).toBe(90);
        expect(parserWindowDelayMs(at(0, 30))).toBe(0);
        expect(parserWindowDelayMs(at(1, 29))).toBe(0);
    });

    it('waits for 00:30 UTC: the same night before it, the next one after the window', () => {
        expect(parserWindowDelayMs(at(0, 10))).toBe(20 * 60_000);
        expect(parserWindowDelayMs(at(1, 30))).toBe((24 * 60 - 60) * 60_000);
        expect(parserWindowDelayMs(at(12, 0))).toBe(12.5 * 3_600_000);
    });
});

describe('enqueueKnowledgeIndexForFiles', () => {
    const SWITCHES = {
        VECTOR_STORE_BACKEND: 'pgvector',
        AI_EMBED_LOCAL_BASE_URL: 'http://127.0.0.1:8089',
        AI_EMBED_LOCAL_MODEL: 'intfloat/multilingual-e5-small',
        AI_EMBED_LOCAL_DIMENSIONS: '384',
    } as const;
    const saved: Record<string, string | undefined> = {};
    beforeEach(() => {
        queued.length = 0;
        for (const [k, v] of Object.entries({ ...SWITCHES, DOC_PARSER_BASE_URL: 'http://docling:5001' })) {
            saved[k] = process.env[k];
            process.env[k] = v;
        }
    });
    afterEach(() => {
        for (const [k, v] of Object.entries(saved)) {
            if (v === undefined) delete process.env[k];
            else process.env[k] = v;
        }
    });

    it('enqueues nothing while no parser is configured: the behaviour before Phase 2', async () => {
        delete process.env.DOC_PARSER_BASE_URL;
        const r = await enqueueKnowledgeIndexForFiles({ tenantId: 't1' }, ['f1'], 'parser-window');
        expect(r).toEqual({ enqueued: 0, skipped: { enqueued: false, reason: 'PARSER_NOT_CONFIGURED' } });
        expect(queued).toHaveLength(0);
    });

    it('delays a parsing run into the window and runs a removal at once, each file once', async () => {
        const noon = new Date(Date.UTC(2026, 11, 4, 12, 0));
        await enqueueKnowledgeIndexForFiles({ tenantId: 't1' }, ['f1', 'f1', null, undefined], 'parser-window', noon);
        await enqueueKnowledgeIndexForFiles({ tenantId: 't1' }, ['f0'], 'now', noon);
        expect(queued).toEqual([
            {
                name: 'knowledge-index',
                payload: { tenantId: 't1', sourceModel: 'FileRecord', sourceId: 'f1', requestId: undefined },
                opts: { delay: 12.5 * 3_600_000 },
            },
            {
                name: 'knowledge-index',
                payload: { tenantId: 't1', sourceModel: 'FileRecord', sourceId: 'f0', requestId: undefined },
                opts: undefined,
            },
        ]);
    });
});
