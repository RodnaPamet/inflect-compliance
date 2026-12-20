/**
 * The "Agent code execution" section of Admin → AI features (Step 4 of
 * `docs/agent-code-execution-design.md`), against the real `messages/en.json`:
 *
 *   - an owner, with the variable unset, toggles it, and the PUT carries
 *     exactly the choice;
 *   - an admin sees the state and who can change it, and no control;
 *   - when the operator's variable decides, the toggle is disabled and the
 *     section says the operator decided, in both directions;
 *   - a refusal is shown, not swallowed;
 *   - every sentence it renders exists in both catalogues.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

jest.mock('next-intl', () => {
    const en = require('../../messages/en.json');
    return {
        useTranslations: (ns?: string) => (key: string) => {
            const dotted = ns ? `${ns}.${key}` : key;
            let cur: unknown = en;
            for (const part of dotted.split('.')) {
                cur = (cur as Record<string, unknown> | undefined)?.[part];
            }
            return typeof cur === 'string' ? cur : dotted;
        },
    };
});

const permissions = { admin: { tenant_lifecycle: true } };
jest.mock('@/lib/tenant-context-provider', () => ({
    usePermissions: () => permissions,
    useTenantApiUrl: () => (path: string) => `/api/t/acme${path}`,
}));

const mutate = jest.fn(async () => undefined);
const swrState: { data: unknown; isLoading: boolean; error: unknown; mutate: typeof mutate } = {
    data: undefined,
    isLoading: false,
    error: undefined,
    mutate,
};
const requested: string[] = [];
jest.mock('@/lib/hooks/use-tenant-swr', () => ({
    useTenantSWR: (path: string) => {
        requested.push(path);
        return swrState;
    },
}));

import {
    CodeExecutionSwitchSection,
    codeExecutionSwitchControl,
    type CodeExecutionSwitchPayload,
} from '@/app/t/[tenantSlug]/(app)/admin/ai-features/CodeExecutionSwitchSection';

const EN = require('../../messages/en.json') as { admin: { codeExecutionSwitch: Record<string, string> } };
const BG = require('../../messages/bg.json') as { admin: { codeExecutionSwitch: Record<string, string> } };
const COPY = EN.admin.codeExecutionSwitch;

type Setting = CodeExecutionSwitchPayload['setting'];
const WORKSPACE_OFF: Setting = { enabled: false, deployment: 'UNSET', planIncludes: true, effective: { on: false, basis: 'WORKSPACE_OFF' } };
const WORKSPACE_ON: Setting = { enabled: true, deployment: 'UNSET', planIncludes: true, effective: { on: true, basis: 'WORKSPACE_ON' } };
const OPERATOR_OFF: Setting = { enabled: true, deployment: 'OFF', planIncludes: true, effective: { on: false, basis: 'DEPLOYMENT_OFF' } };
const OPERATOR_ON: Setting = { enabled: false, deployment: 'ON', planIncludes: true, effective: { on: true, basis: 'DEPLOYMENT_ON' } };

function arrange(setting: Setting, canChange: boolean) {
    permissions.admin.tenant_lifecycle = canChange;
    swrState.data = { setting };
    return render(<CodeExecutionSwitchSection />);
}

const fetchMock = jest.fn();
beforeEach(() => {
    swrState.data = undefined;
    swrState.error = undefined;
    requested.length = 0;
    mutate.mockClear();
    fetchMock.mockReset();
    (global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

describe('CodeExecutionSwitchSection', () => {
    it('reads the switch from its own route', () => {
        arrange(WORKSPACE_OFF, true);
        expect(requested).toEqual(['/admin/code-execution']);
    });

    it('an owner turns it on, and the PUT carries exactly that', async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ setting: WORKSPACE_ON }) });
        arrange(WORKSPACE_OFF, true);
        expect(screen.getByTestId('code-execution-switch')).toHaveAttribute('data-control', 'editable');
        expect(screen.getByTestId('code-execution-switch-state')).toHaveTextContent(COPY.off);
        const toggle = screen.getByTestId('code-execution-switch-toggle');
        expect(toggle).toBeEnabled();
        expect(toggle).toHaveTextContent(COPY.turnOn);

        await user.click(toggle);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0];
        expect(url).toBe('/api/t/acme/admin/code-execution');
        expect(init.method).toBe('PUT');
        expect(JSON.parse(init.body)).toEqual({ enabled: true });
        await waitFor(() => expect(mutate).toHaveBeenCalled());
    });

    it('an owner turns it off from on', async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue({ ok: true, json: async () => ({ setting: WORKSPACE_OFF }) });
        arrange(WORKSPACE_ON, true);
        expect(screen.getByTestId('code-execution-switch-state')).toHaveTextContent(COPY.on);
        expect(screen.getByTestId('code-execution-switch-toggle')).toHaveTextContent(COPY.turnOff);
        await user.click(screen.getByTestId('code-execution-switch-toggle'));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ enabled: false });
    });

    it('an admin sees the state and who can change it, and no control', () => {
        arrange(WORKSPACE_ON, false);
        expect(screen.getByTestId('code-execution-switch')).toHaveAttribute('data-control', 'read-only');
        expect(screen.getByTestId('code-execution-switch-state')).toHaveTextContent(COPY.on);
        expect(screen.queryByTestId('code-execution-switch-toggle')).toBeNull();
        expect(screen.getByTestId('code-execution-switch-owner-only')).toHaveTextContent(COPY.ownerOnly);
    });

    it.each([
        ['off', OPERATOR_OFF, 'operatorOff', 'storedOn', COPY.off],
        ['on', OPERATOR_ON, 'operatorOn', 'storedOff', COPY.on],
    ] as const)('when the operator turned it %s for every workspace, the toggle is disabled with the reason', (_dir, setting, said, stored, state) => {
        arrange(setting, true);
        expect(screen.getByTestId('code-execution-switch')).toHaveAttribute('data-control', 'operator-decides');
        expect(screen.getByTestId('code-execution-switch-state')).toHaveTextContent(state);
        expect(screen.getByTestId('code-execution-switch-toggle')).toBeDisabled();
        expect(screen.getByTestId('code-execution-switch-operator')).toHaveTextContent(COPY[said]);
        expect(screen.getByTestId('code-execution-switch-stored')).toHaveTextContent(COPY[stored]);
    });

    it('a plan that does not include it (D-CX-7) says which plans do, and offers no Turn on', () => {
        const excluded: Setting = { enabled: false, deployment: 'UNSET', planIncludes: false, effective: { on: false, basis: 'PLAN_EXCLUDES' } };
        arrange(excluded, true);
        expect(screen.getByTestId('code-execution-switch')).toHaveAttribute('data-control', 'plan-excludes');
        expect(screen.getByTestId('code-execution-switch-toggle')).toBeDisabled();
        expect(screen.getByTestId('code-execution-switch-plan')).toHaveTextContent(COPY.planExcludes);
    });

    it('a stored "on" on a plan that no longer includes it can still be turned off', () => {
        const moved: Setting = { enabled: true, deployment: 'UNSET', planIncludes: false, effective: { on: false, basis: 'PLAN_EXCLUDES' } };
        arrange(moved, true);
        expect(screen.getByTestId('code-execution-switch')).toHaveAttribute('data-control', 'editable');
        expect(screen.getByTestId('code-execution-switch-toggle')).toBeEnabled();
        expect(screen.getByTestId('code-execution-switch-toggle')).toHaveTextContent(COPY.turnOff);
        expect(screen.getByTestId('code-execution-switch-plan')).toBeInTheDocument();
    });

    it('the control follows the viewer and the deployment, as the server decides', () => {
        expect(codeExecutionSwitchControl(WORKSPACE_OFF, false)).toBe('read-only');
        expect(codeExecutionSwitchControl(OPERATOR_ON, false)).toBe('read-only');
        expect(codeExecutionSwitchControl(OPERATOR_ON, true)).toBe('operator-decides');
        expect(codeExecutionSwitchControl(OPERATOR_OFF, true)).toBe('operator-decides');
        expect(codeExecutionSwitchControl(WORKSPACE_ON, true)).toBe('editable');
    });

    it('shows a refusal rather than swallowing it', async () => {
        const user = userEvent.setup();
        fetchMock.mockResolvedValue({
            ok: false,
            status: 403,
            json: async () => ({ error: { message: 'Only an owner can turn agent code execution on or off for this workspace.' } }),
        });
        arrange(WORKSPACE_OFF, true);
        await user.click(screen.getByTestId('code-execution-switch-toggle'));
        expect(await screen.findByTestId('code-execution-switch-save-failed')).toHaveTextContent(/owner/);
        expect(mutate).not.toHaveBeenCalled();
    });

    it('every sentence exists in both catalogues', () => {
        expect(Object.keys(BG.admin.codeExecutionSwitch).sort()).toEqual(Object.keys(COPY).sort());
        for (const key of Object.keys(COPY)) {
            expect(typeof BG.admin.codeExecutionSwitch[key]).toBe('string');
            expect(BG.admin.codeExecutionSwitch[key]).not.toBe('');
        }
    });
});
