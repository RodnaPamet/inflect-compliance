/**
 * A KILL'S SANDBOX DELETION IS GATED BY ONE SOURCE CONSTANT, ASKED FIRST
 * (#6207, following #6204), and the constant is ON since owner decision
 * D-CX-5 (2026-12-20, agent code execution Step 6).
 *
 * The pattern `HOSTED_MANAGED_AGENTS_ACTIVE` and `TYPESAFE_SUBPROCESSOR_ACTIVE`
 * already follow: the code for a consequential act may exist before anybody has
 * authorised the act. Deleting a customer's running compute from their own
 * gateway is that kind of act, and it has never happened in production — the
 * sweep's deleter has always been an optional injection whose own docblock says
 * "Absent in production today. Without one, nothing is deleted."
 *
 * The owner flipped it on 2026-12-20 (D-CX-5): a code run's sandbox that
 * survived a kill would break the rule that a kill reaches every engine. The
 * shape below still holds, because setting it back to false is the rollback
 * and it must stay a reviewed one-line diff:
 *
 *   1. `KILL_DELETES_SANDBOXES_ACTIVE` is a PLAIN boolean literal, in a module
 *      that imports nothing, and nothing in `src/` writes it. Not an env var,
 *      not a tenant setting, not an admin toggle — any of those would let the
 *      first real deletion happen without a reviewed diff.
 *   2. `killSandboxDeleterFromEnv` asks the constant FIRST, before it reads any
 *      identity path or builds a transport, so a deploy with a client identity
 *      still supplies no deleter.
 *   3. The deleter it would build sends the gateway's NAME. That is the whole of
 *      #6204: addressed by id a delete matches nothing, answers ALREADY_ABSENT
 *      and leaves the container running — while the sweep reports the agent's
 *      sandboxes stopped, which is the false assurance the kill drill produced.
 *
 * The source is read as well as the behaviour, because in a test process with
 * no gateway identity every path returns the same `undefined` and nothing
 * observable distinguishes a factory that asks first from one that builds a
 * transport and discards it.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

import { codeOf, functionBodyOf } from '../helpers/source-blocks';
import { repoRelativeFiles } from '../helpers/repo-files';

import { KILL_DELETES_SANDBOXES_ACTIVE } from '@/lib/agentic/openshell/kill-deletes-sandboxes';

const ROOT = path.resolve(__dirname, '../..');
/*
    MASKED AT THE READ, not at each assertion — the Class A ratchet's own
    prescribed fix. `codeOf` blanks comments and KEEPS string literals, so the
    assertions below are about this repository's CODE and not about the prose
    describing it, and an assertion added here later is covered without anybody
    remembering to.

    It is load-bearing for this file in particular: every docblock here quotes
    the thing it forbids — `process.env`, a tenant setting, `sandboxId` — so an
    unmasked `not.toMatch` would read its own explanation and fail, and an
    unmasked `toContain` could be satisfied by a comment after the code it names
    was deleted.
*/
const read = (rel: string) => codeOf(fs.readFileSync(path.join(ROOT, rel), 'utf8'));

const CONSTANT_FILE = 'src/lib/agentic/openshell/kill-deletes-sandboxes.ts';
const DELETER_FILE = 'src/app-layer/integrations/cloud-posture/sandboxed-collector-exec.ts';
const CONSTANT = 'KILL_DELETES_SANDBOXES_ACTIVE';

describe('a kill deletes sandboxes only through the one source constant (D-CX-5: on)', () => {
    it('the constant is true, and it is a plain literal', () => {
        expect(KILL_DELETES_SANDBOXES_ACTIVE).toBe(true);
        const src = read(CONSTANT_FILE);
        // A LITERAL needle, not a template — #6204's sibling lesson. A needle
        // built in a template is the un-analysable shape the Class D ratchet
        // bounds, and this file tripped its ceiling by exactly this one site.
        expect(src).toContain('export const KILL_DELETES_SANDBOXES_ACTIVE = true;');
        // Not an env var, a template or a tenant setting: each of those would
        // let the first real deletion happen with no diff to review.
        expect(src).not.toMatch(/process\.env|from '@\/env'|prisma|TenantSecuritySettings/);
    });

    it('the module imports nothing, so every reader can ask cheaply', () => {
        // A leaf, as `managed-agents/hosted-activation.ts` is: the kill switch
        // and this guard both ask "does a kill delete?" without loading a
        // transport, the gateway contract or the environment module.
        expect(read(CONSTANT_FILE)).not.toMatch(/^\s*import\s/m);
    });

    it('nothing in src/ WRITES it — only the one module declares it', () => {
        const writers = repoRelativeFiles()
            .filter((f) => f.startsWith('src/') && /\.tsx?$/.test(f))
            .filter((f) => f !== CONSTANT_FILE)
            .filter((f) => new RegExp(`${CONSTANT}\\s*=[^=]`).test(read(f)));
        expect(writers).toEqual([]);
    });

    it('the deleter asks the constant BEFORE it reads an identity or builds a transport', () => {
        const body = functionBodyOf(read(DELETER_FILE), 'killSandboxDeleterFromEnv');
        const atConstant = body.indexOf(CONSTANT);
        const atIdentity = body.indexOf('gatewayTransportIsConfigured');
        const atTransport = body.indexOf('grpcSandboxTransport');
        expect(atConstant).toBeGreaterThanOrEqual(0);
        expect(atIdentity).toBeGreaterThan(atConstant);
        expect(atTransport).toBeGreaterThan(atConstant);
        // And the first thing it does with it is return.
        expect(body).toMatch(new RegExp(`if \\(!${CONSTANT}\\) return undefined;`));
    });

    it('without a gateway identity it still returns no deleter', () => {
        // The behavioural half a test process can observe: the constant is on,
        // but a deploy with no client identity has nothing to delete with, so
        // the sweep records `transport-absent` with the count it would have
        // reached rather than claiming a deletion.
        const mod = require('@/app-layer/integrations/cloud-posture/sandboxed-collector-exec') as {
            killSandboxDeleterFromEnv: () => unknown;
        };
        expect(mod.killSandboxDeleterFromEnv()).toBeUndefined();
    });

    it('the deleter it WOULD build deletes by NAME, never by id', () => {
        /*
            #6204's measurement, held here because a test process has no
            gateway identity, so the behaviour is not observable: one sandbox was name
            `unbeatable-whitefly`, id `9c5cb950-…`, a get by name FOUND it and a
            get by id did not. A delete addressed by id answers ALREADY_ABSENT
            and leaks the container, and the sweep reports it stopped.
        */
        const body = functionBodyOf(read(DELETER_FILE), 'killSandboxDeleterFromEnv');
        expect(body).toContain('deleteSandbox({ sandboxName })');
        expect(body).toContain('awaitDeleted({ sandboxName,');
        expect(body).not.toMatch(/sandboxId/);
        // The closure's parameter is named for what it carries, so a caller
        // passing an id is reading a mislabelled field rather than guessing.
        expect(body).toContain('async (sandboxName: string): Promise<void>');
    });

    it('the sweep passes the lease NAME, which is what makes the deleter correct', () => {
        const sweepSrc = read('src/app-layer/integrations/openshell-sandbox-leases.ts');
        expect(sweepSrc).toContain('await input.deleteSandbox(lease.sandboxName);');
        expect(sweepSrc).not.toContain('deleteSandbox(lease.sandboxId)');
    });
});
