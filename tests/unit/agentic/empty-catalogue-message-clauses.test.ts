/**
 * #5045 — the sentence an EMPTY_CATALOGUE run settles with, for the terms the
 * candidate list applies before the offer sees a tool (a profile tool the
 * agent is not granted, a tool missing from the catalogue, a permission the
 * acting context lacks), for a profile that names no tool at all, and for a
 * run with no grant list.
 */
import { emptyCatalogueMessage, emptyCatalogueReasons } from '@/lib/agentic/empty-catalogue-message';
import { EMPTY_TOOLSET_MESSAGE } from '@/lib/agentic/flue/empty-toolset-message';

const granted = (...names: string[]) => new Set(names);
const CATALOGUE = ['list_risks', 'list_controls', 'list_tasks', 'propose_task'];

describe('the terms applied before the offer', () => {
    it('names a profile tool the agent is not granted', () => {
        const msg = emptyCatalogueMessage('tool_runner', {
            grantedTools: granted('list_risks'),
            permittedTools: null,
            offeredTools: CATALOGUE,
            omitted: [],
            profileTools: ['list_controls'],
        });
        expect(msg).toContain('Withheld: the profile names tools the agent is not granted (list_controls).');
        // The grant the profile did not name is the author's choice, not a withholding.
        expect(msg).not.toContain('(list_risks)');
    });

    it('names a granted tool missing from the catalogue, with why an external tool drops out', () => {
        const msg = emptyCatalogueMessage('flue', {
            grantedTools: granted('ext_lookup'),
            permittedTools: null,
            offeredTools: CATALOGUE,
            omitted: [],
        });
        expect(msg).toContain("Withheld: not in this run's tool catalogue (ext_lookup)");
        expect(msg).toContain('an external tool drops out when its definition changed after it was accepted');
    });

    it('names the acting context\'s permission when the tool is granted, catalogued and permitted', () => {
        const msg = emptyCatalogueMessage('managed_agents', {
            grantedTools: granted('list_tasks'),
            permittedTools: ['list_tasks'],
            offeredTools: CATALOGUE,
            omitted: [],
        });
        expect(msg).toBe(
            'managed_agents_no_tools_offered: this agent holds 1 MCP tool grant, but none reached this run, so the ' +
                'run had nothing to read and its conclusion is based on no data. Withheld: the run acts for someone ' +
                'without the permission these tools need (list_tasks).',
        );
    });

    it('reads a profile tool as a permission term when the run carries no grant list', () => {
        const reasons = emptyCatalogueReasons({
            grantedTools: null,
            permittedTools: null,
            offeredTools: CATALOGUE,
            omitted: [],
            profileTools: ['list_risks'],
        });
        expect(Object.fromEntries(reasons)).toEqual({ PERMISSION: ['list_risks'] });
    });
});

describe('a read-only profile run with more than one term', () => {
    it('names the propose tools as not offered, without saying the profile names only them', () => {
        const msg = emptyCatalogueMessage('tool_runner', {
            grantedTools: granted('list_risks', 'propose_task'),
            permittedTools: null,
            offeredTools: CATALOGUE,
            omitted: [
                { name: 'propose_task', reason: 'READ_ONLY_WORKFLOW' },
                { name: 'list_risks', reason: 'SCOPE' },
            ],
            profileTools: ['list_risks', 'propose_task'],
        });
        expect(msg).toContain('propose tools, which this read-only run is not offered (propose_task)');
        expect(msg).toContain("outside the credential's scopes (list_risks)");
        expect(msg).not.toContain('the profile names only propose tools');
    });
});

describe('when nothing can be named', () => {
    it('says the grants could not be offered when the profile names no tool', () => {
        const msg = emptyCatalogueMessage('flue', {
            grantedTools: granted('list_risks', 'list_tasks'),
            permittedTools: null,
            offeredTools: CATALOGUE,
            omitted: [],
            profileTools: [],
        });
        expect(msg).toBe(
            'flue_no_tools_offered: this agent holds 2 MCP tool grants, but none of them could be offered to this ' +
                'run, so the run had nothing to read and its conclusion is based on no data.',
        );
        expect(msg).not.toBe(EMPTY_TOOLSET_MESSAGE);
    });

    it('counts a single grant in the singular', () => {
        const msg = emptyCatalogueMessage('tool_runner', {
            grantedTools: granted('list_risks'),
            omitted: [],
            profileTools: [],
        });
        expect(msg).toContain('this agent holds 1 MCP tool grant, but none of them could be offered');
    });

    it('says no tool reached the run when it carries no grant list but an omission is named', () => {
        const msg = emptyCatalogueMessage('flue', {
            grantedTools: null,
            omitted: [{ name: 'list_risks', reason: 'AUTONOMY' }],
        });
        expect(msg).toBe(
            'flue_no_tools_offered: no tool reached this run, so the run had nothing to read and its conclusion is ' +
                "based on no data. Withheld: above the agent's autonomy ceiling (list_risks).",
        );
    });
});
