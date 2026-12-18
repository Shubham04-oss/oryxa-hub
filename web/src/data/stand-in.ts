// ponytail: every stand-in answers from this module's memory; it resets on reload. Replace each
// data module's body with a hub call once the hub serves that page.

/** A short pause, so loading states are visible while building against stand-ins. */
export const pause = () => new Promise((resolve) => setTimeout(resolve, 150));

export const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
