/**
 * Hand the browser to Microsoft's sign-in page for Work IQ (Agent 365 Step 5a).
 *
 * A module of its own so a rendered test can replace it: jsdom implements no
 * navigation, and its `window.location` cannot be spied on. The calendar
 * connect control does the same (`calendar/_components/connect/leave-for-provider.ts`).
 */
export function leaveForMicrosoft(authorizeUrl: string): void {
    window.location.assign(authorizeUrl);
}
