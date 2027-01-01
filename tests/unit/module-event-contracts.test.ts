/**
 * Module events follow published, versioned contracts (Inflect Business,
 * microservice enabler E1).
 *
 * A module's outbox event is a queue job today and could be another process's
 * message tomorrow. That is only possible without a rewrite if every event is
 * declared by name and version, its consumer and the models it names are the
 * module's own, and the published document says exactly what the code writes.
 * This test holds all of it; `appendModuleEvent` refuses an undeclared event at
 * run time, and the dispatcher's version rule is proved in
 * `tests/integration/module-outbox.test.ts`.
 *
 * Regenerate the document after changing a contract:
 *   UPDATE_MODULE_EVENTS_ASYNCAPI=1 npx jest tests/unit/module-event-contracts.test.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import { GRANTED_MODULE_MANIFESTS } from '@/lib/modules/registry';
import { moduleOfJobName, type GrantedModuleId } from '@/lib/modules/gate';
import { MODULE_EVENT_CONTRACTS, moduleEventContractFor, moduleEventContracts } from '@/lib/modules/event-contracts';
import {
    MODULE_EVENTS_ASYNCAPI_PATH,
    moduleEventsAsyncApi,
    moduleEventsAsyncApiText,
} from '@/lib/modules/module-events-asyncapi';
import { modelOwnership, readRepoFile } from '../helpers/module-boundaries';

const ROOT = path.resolve(__dirname, '../..');
const MODULES = Object.keys(MODULE_EVENT_CONTRACTS) as GrantedModuleId[];
const contracts = moduleEventContracts();
const ownership = modelOwnership();

/** Jobs the outbox can hand an event to: their payload is the module event envelope, for one of them also a workspace's daily look. */
function eventConsumerJobs(): string[] {
    const text = readRepoFile('src/app-layer/jobs/types.ts');
    return [...text.matchAll(/^\s*'([a-z0-9-]+)': ModuleEventJobPayload(?: \| \{ tenantId: string \})?;$/gm)].map((m) => m[1]).sort();
}

describe('the population is real', () => {
    it('every granted module has a list, and CRM publishes its events', () => {
        expect([...MODULES].sort()).toEqual(Object.keys(GRANTED_MODULE_MANIFESTS).sort());
        expect(MODULE_EVENT_CONTRACTS.CRM.length).toBeGreaterThanOrEqual(6);
    });

    it('finds the jobs the outbox hands events to', () => {
        expect(eventConsumerJobs().length).toBeGreaterThanOrEqual(6);
    });
});

describe('each contract', () => {
    it.each(contracts.map((c) => [c.name, c] as const))('%s is well formed and its module\'s own', (_name, c) => {
        const manifest = GRANTED_MODULE_MANIFESTS[c.module];
        const problems: string[] = [];
        const namePattern = new RegExp(`^${manifest.root}(\\.[a-z][a-z0-9_]*){2,}$`);
        if (!namePattern.test(c.name)) problems.push(`name ${c.name} is not ${manifest.root}.<thing>.<what happened>`);
        if (!Number.isInteger(c.version) || c.version < 1) problems.push(`version ${c.version} is not a whole number from 1`);
        if (!manifest.jobs.includes(c.consumer)) problems.push(`consumer ${c.consumer} is not one of the manifest's jobs`);
        if (moduleOfJobName(c.consumer) !== c.module) problems.push(`consumer ${c.consumer} is not named for ${c.module}`);
        if (c.entityTypes.length === 0) problems.push('names no model');
        if (new Set(c.entityTypes).size !== c.entityTypes.length) problems.push('names a model twice');
        for (const model of c.entityTypes) {
            if (ownership.get(model)?.owner !== c.module) problems.push(`${model} is not a model ${c.module} owns`);
        }
        if (c.summary.trim().length < 20 || !c.summary.trim().endsWith('.')) problems.push('summary is not a sentence');
        expect(problems).toEqual([]);
    });
});

describe('across contracts', () => {
    it('no name is declared twice, in any module', () => {
        const names = contracts.map((c) => c.name);
        expect(names.filter((n, i) => names.indexOf(n) !== i)).toEqual([]);
    });

    it('a consumer and a model resolve to one contract at most', () => {
        const pairs = contracts.flatMap((c) => c.entityTypes.map((t) => `${c.consumer} ${t}`));
        expect(pairs.filter((p, i) => pairs.indexOf(p) !== i)).toEqual([]);
    });

    it('every job the outbox hands events to has a contract, and every contract names such a job', () => {
        const consumers = [...new Set(contracts.map((c) => c.consumer))].sort();
        expect(consumers).toEqual(eventConsumerJobs());
    });

    it('the writer resolves exactly the declared pairs', () => {
        for (const c of contracts) {
            for (const model of c.entityTypes) {
                expect(moduleEventContractFor(c.module, c.consumer, model)).toMatchObject({ name: c.name, version: c.version });
            }
            expect(moduleEventContractFor(c.module, c.consumer, 'Task')).toBeNull();
            for (const other of MODULES.filter((m) => m !== c.module)) {
                expect(moduleEventContractFor(other, c.consumer, c.entityTypes[0])).toBeNull();
            }
        }
        expect(moduleEventContractFor('CRM', 'crm-not-a-job', 'CrmStageChange')).toBeNull();
    });
});

describe('the published document', () => {
    const file = path.join(ROOT, MODULE_EVENTS_ASYNCAPI_PATH);

    /** The parts of the document these cases read. */
    interface AsyncApiDoc {
        asyncapi: string;
        info: { version: string };
        channels: Record<string, unknown>;
        operations: Record<string, unknown>;
        components: {
            messages: Record<
                string,
                { payload: { additionalProperties: boolean; properties: Record<string, { const?: unknown; enum?: unknown[] }> } }
            >;
        };
    }

    it('is committed and equal to the contracts (regenerate with UPDATE_MODULE_EVENTS_ASYNCAPI=1)', () => {
        const text = moduleEventsAsyncApiText();
        if (process.env.UPDATE_MODULE_EVENTS_ASYNCAPI === '1') fs.writeFileSync(file, text);
        expect(fs.existsSync(file)).toBe(true);
        expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(JSON.parse(text));
        expect(fs.readFileSync(file, 'utf8')).toBe(text);
    });

    it('is AsyncAPI 3.0 with one message per contract version and two operations each', () => {
        const doc = moduleEventsAsyncApi() as unknown as AsyncApiDoc;
        expect(doc.asyncapi).toBe('3.0.0');
        const messageIds = Object.keys(doc.components.messages).sort();
        expect(messageIds).toEqual(contracts.map((c) => `${c.name}.v${c.version}`).sort());
        expect(Object.keys(doc.operations).length).toBe(contracts.length * 2);
        expect(Object.keys(doc.channels).sort()).toEqual([...new Set(contracts.map((c) => c.consumer))].sort());
        for (const id of [...messageIds, ...Object.keys(doc.operations), ...Object.keys(doc.channels)]) {
            expect(id).toEqual(expect.stringMatching(/^[A-Za-z0-9._-]+$/));
        }
    });

    it('every $ref in it resolves inside the document', () => {
        const doc = moduleEventsAsyncApi();
        const refs: string[] = [];
        const walk = (node: unknown): void => {
            if (Array.isArray(node)) node.forEach(walk);
            else if (node !== null && typeof node === 'object') {
                for (const [key, value] of Object.entries(node)) {
                    if (key === '$ref' && typeof value === 'string') refs.push(value);
                    else walk(value);
                }
            }
        };
        walk(doc);
        expect(refs.length).toBe(contracts.length * 5);
        const resolve = (ref: string): unknown =>
            ref
                .replace(/^#\//, '')
                .split('/')
                .reduce<unknown>((at, part) => (at !== null && typeof at === 'object' ? (at as Record<string, unknown>)[part] : undefined), doc);
        expect(refs.filter((r) => !r.startsWith('#/') || resolve(r) === undefined)).toEqual([]);
    });

    it('the payload names the contract and carries identifiers only', () => {
        const doc = moduleEventsAsyncApi() as unknown as AsyncApiDoc;
        for (const c of contracts) {
            const payload = doc.components.messages[`${c.name}.v${c.version}`].payload;
            expect(payload.additionalProperties).toBe(false);
            expect(Object.keys(payload.properties).sort()).toEqual(
                ['entityId', 'entityType', 'eventName', 'eventVersion', 'outboxEventId', 'policyRevision', 'tenantId'],
            );
            expect(payload.properties.eventName.const).toBe(c.name);
            expect(payload.properties.eventVersion.const).toBe(c.version);
            expect(payload.properties.entityType.enum).toEqual([...c.entityTypes]);
        }
    });

    it('its version moves when a contract is added or raised', () => {
        const doc = moduleEventsAsyncApi() as unknown as AsyncApiDoc;
        const raises = contracts.reduce((n, c) => n + c.version - 1, 0);
        expect(doc.info.version).toBe(`1.${contracts.length}.${raises}`);
    });
});
