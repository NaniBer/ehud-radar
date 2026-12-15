// Sign-up numbers come from one swappable connection. Until the tech team provides
// a real feed, Radar either says it is not connected or shows clearly labelled demo data.
// X is tracked as a secondary channel. It has no follower target yet, so it is never scored.
export const signupChannels = ['youtube', 'tiktok', 'instagram', 'linkedin', 'telegram', 'x'] as const;
export type SignupChannel = typeof signupChannels[number];

export type SignupSource = { name: string; where: string; platform: SignupChannel | 'email' | 'none'; count: number };
export type SignupsReport = {
  status: 'connected' | 'demo' | 'not_connected' | 'error';
  // Set when the live service could not be reached and these are the last numbers it gave.
  stale?: string;
  // Present for live numbers: whole finished UTC days, compared with the same number of days before.
  // Everything since the first sign-up in the feed, added up from whole finished days. Missing if the history could not be loaded.
  allTime?: { total: number; since: string; through: string; monthly: { month: string; count: number }[] };
  window?: {
    from: string; to: string; previousFrom: string; previousTo: string; days: number;
    change: { value: number; previous: number; changePct: number | null };
    todaySoFar: { date: string; count: number };
  };
  message: string;
  total: number | null;
  paying: number | null;
  ethiopia: number | null;
  international: number | null;
  daily: { date: string; count: number }[];
  sources: SignupSource[];
};
export type SignupsProvider = { report(asOf: string): Promise<SignupsReport> };

export function createNotConnectedSignups(): SignupsProvider {
  return {
    async report() {
      return {
        status: 'not_connected',
        message: 'Sign-up numbers are not connected yet. Radar will show them once the tech team gives it read access to sign-ups.',
        total: null, paying: null, ethiopia: null, international: null, daily: [], sources: [],
      };
    },
  };
}

const demoDaily = [4, 7, 5, 9, 6, 3, 8, 11, 7, 6, 9, 12, 8, 10];
const demoSources: SignupSource[] = [
  { name: 'Best-of reel link', where: 'Telegram post', platform: 'telegram', count: 22 },
  { name: 'Client spotlight link', where: 'Telegram post', platform: 'telegram', count: 6 },
  { name: "How it's made link", where: 'Telegram post', platform: 'telegram', count: 5 },
  { name: 'Proof post link', where: 'LinkedIn post', platform: 'linkedin', count: 9 },
  { name: 'Client spotlight link', where: 'LinkedIn post', platform: 'linkedin', count: 3 },
  { name: 'Link in bio', where: 'TikTok', platform: 'tiktok', count: 25 },
  { name: 'Link in bio', where: 'Instagram', platform: 'instagram', count: 12 },
  { name: 'Christmas email link', where: 'Email, international', platform: 'email', count: 14 },
  { name: 'No source tag', where: 'Direct or unknown', platform: 'none', count: 9 },
];

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

// Invented numbers for the prototype only. Always reported with status 'demo'.
export function createDemoSignups(): SignupsProvider {
  return {
    async report(asOf) {
      const daily = demoDaily.map((count, index) => ({ date: addDays(asOf, index - (demoDaily.length - 1)), count }));
      return {
        status: 'demo',
        message: 'Demo data. These sign-up numbers are invented to show the layout and are not real counts.',
        total: 2480, paying: 312, ethiopia: 1690, international: 790,
        daily,
        sources: demoSources.map((source) => ({ ...source })),
      };
    },
  };
}
