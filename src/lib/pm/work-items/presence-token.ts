/** What the presence-token route answers an item's detail (Islestone module A28c). Client-safe. */
export interface PresenceToken {
    token: string;
    /** The room's name on the collaboration server. */
    documentName: string;
    expiresInMs: number;
    refreshInMs: number;
}
