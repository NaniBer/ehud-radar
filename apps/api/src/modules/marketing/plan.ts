// Fixed dates from the "Ready When You Are" campaign plan. Change them here, in one place.
export const keyDates = [
  { date: '2026-11-30', label: 'Teasers and bio updates begin' },
  { date: '2026-12-12', label: 'Office launch, invite-only (12 to 13 Dec)' },
  { date: '2026-12-14', label: 'Campaign posts begin' },
  { date: '2027-01-04', label: 'Boost checkpoint' },
  { date: '2027-01-05', label: 'Genna email' },
  { date: '2027-01-07', label: 'Genna content' },
  { date: '2027-01-19', label: 'Timket content' },
  { date: '2027-01-25', label: 'Challenge announced' },
  { date: '2027-02-28', label: 'Campaign wrap-up' },
] as const;

export const contentTypes = ['Getting ready', 'The work', 'The people', "How it's made", 'Your turn'] as const;
export const postLanguages = ['English', 'English + Amharic subtitles', 'Amharic'] as const;

// The plan's "Before launch" checklist. Every item starts open, since nothing has been confirmed done.
export const readinessItems = [
  { key: 'bios', label: 'Update the Instagram and LinkedIn bios, which still say Seattle' },
  { key: 'site-links', label: 'Add TikTok and Telegram links to ehudai.com' },
  { key: 'follower-sheet', label: 'Set up the weekly follower tracking sheet' },
  { key: 'campaign-links', label: 'Create campaign links for the website, Telegram and challenge sign-up' },
  { key: 'enterprise-one-pager', label: 'Write the Enterprise one-pager and finalize team pricing' },
  { key: 'enterprise-page', label: 'Add training to the Enterprise page on ehudai.com' },
  { key: 'event-creators', label: 'Brief event creators on the hashtag #EhudReady' },
] as const;
