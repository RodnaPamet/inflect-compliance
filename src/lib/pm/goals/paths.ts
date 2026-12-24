/**
 * Where the PM module's goals and initiatives are shown (Islestone module A16;
 * Islestone's owner decision 222, one Roadmap entry), relative to the
 * workspace. Client-safe: the pages, the pickers and an item's breadcrumb link
 * through these, so no two of them name an address apart.
 */
export const ROADMAP_PAGES = {
    roadmap: '/pm/roadmap',
    goals: '/pm/roadmap/goals',
    goal: (id: string) => `/pm/roadmap/goals/${encodeURIComponent(id)}`,
    initiatives: '/pm/roadmap/initiatives',
    initiative: (id: string) => `/pm/roadmap/initiatives/${encodeURIComponent(id)}`,
} as const;
