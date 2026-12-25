/**
 * What the ERP screens offer an approver on their own work (Inflect Business
 * P18): nothing while a second person is needed, everything once the owner
 * let one person approve, and then always known to be done alone. The server
 * decides either way; the screens must not offer what it refuses.
 */
import { ASSET_REFUSALS, assetSteps, changeSteps, depreciationSteps, type AssetViewer } from '@/lib/erp/assets/register-ui';
import { CLOSE_REFUSALS, closeApproverPath, closeWaitOf, mayLock, type CloseRights, type CloseRunWire } from '@/lib/erp/close/close-ui';

const run = (over: Partial<CloseRunWire> = {}) =>
    ({ closeStatus: 'PROVISIONAL', frozenIsCurrent: true, frozenByUserId: 'me', items: [], ...over }) as unknown as CloseRunWire;
const rights = (over: Partial<CloseRights> = {}): CloseRights => ({ prepare: true, approve: true, userId: 'me', onePersonAllowed: false, ...over });
const viewer = (over: Partial<AssetViewer> = {}): AssetViewer => ({ userId: 'me', manages: true, approves: true, onePersonAllowed: false, ...over });

describe('the lock of a month', () => {
    it.each([
        ['their own freeze, two needed', {}, {}, 'OTHER_PERSON'],
        ['their own freeze, one enough', {}, { onePersonAllowed: true }, 'READY'],
        ["somebody else's freeze", { frozenByUserId: 'ana' }, {}, 'READY'],
        ['one enough, but no approver', {}, { onePersonAllowed: true, approve: false }, 'APPROVER'],
        ['one enough, but not frozen', { closeStatus: 'OPEN' }, { onePersonAllowed: true }, 'FREEZE'],
        ['one enough, but the freeze is old', { frozenIsCurrent: false }, { onePersonAllowed: true }, 'FREEZE_AGAIN'],
    ] as const)('%s', (_name, over, who, waits) => {
        const asked = run(over as Partial<CloseRunWire>);
        expect(closeWaitOf(asked, rights(who))).toBe(waits);
        expect(mayLock(asked, rights(who))).toBe(waits === 'READY');
    });

    it('is set per book, and names who may change it', () => {
        expect(closeApproverPath('b1')).toBe('/erp/books/b1/close/approver-setting');
        expect(CLOSE_REFUSALS).toContain('ERP_CLOSE_APPROVER_OWNER_ONLY');
        expect(ASSET_REFUSALS).toContain('ERP_ASSET_SELF_APPROVAL');
    });
});

const RECORDS = [
    ['an asset', (by: string, who: AssetViewer, waits = true) => assetSteps({ assetStatus: waits ? 'PENDING_APPROVAL' : 'ACTIVE', preparedByUserId: by, events: [] }, who)],
    ['a change', (by: string, who: AssetViewer, waits = true) => changeSteps({ eventStatus: waits ? 'PROPOSED' : 'POSTED', proposedByUserId: by }, who)],
    ['a batch', (by: string, who: AssetViewer, waits = true) => depreciationSteps({ runStatus: waits ? 'PREPARED' : 'POSTED', preparedByUserId: by }, who)],
] as const;

describe.each(RECORDS)('the approval of %s', (_name, steps) => {
    it('is not offered on their own work while two are needed', () => {
        expect(steps('me', viewer())).toMatchObject({ approve: false, ownWork: true, alone: false });
        expect(steps('ana', viewer())).toMatchObject({ approve: true, ownWork: false, alone: false });
    });

    it('is offered on their own work, as done alone, once one is enough', () => {
        expect(steps('me', viewer({ onePersonAllowed: true }))).toMatchObject({ approve: true, ownWork: false, alone: true });
        expect(steps('ana', viewer({ onePersonAllowed: true }))).toMatchObject({ approve: true, alone: false });
    });

    it('still takes an approver and a record that waits', () => {
        expect(steps('me', viewer({ onePersonAllowed: true, approves: false }))).toMatchObject({ approve: false, ownWork: false, alone: false });
        expect(steps('me', viewer({ onePersonAllowed: true }), false)).toMatchObject({ approve: false, ownWork: false, alone: false });
    });
});
