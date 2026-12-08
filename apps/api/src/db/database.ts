import pg from 'pg';
import type { Pool } from 'pg';

export function openDatabase(connectionString: string) {
  return new pg.Pool({ connectionString, connectionTimeoutMillis: 5000, max: 10 });
}

export async function migrateDatabase(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS account (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      username TEXT NOT NULL UNIQUE CHECK (username = 'ehudaiuser'),
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS session (
      sid VARCHAR PRIMARY KEY,
      sess JSON NOT NULL,
      expire TIMESTAMP(6) NOT NULL
    );
    CREATE INDEX IF NOT EXISTS session_expire_idx ON session (expire);
    CREATE TABLE IF NOT EXISTS prospects (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL CHECK (category IN ('agency', 'production_company', 'filmmaker', 'creator', 'brand', 'education', 'community', 'other')),
      website TEXT NOT NULL DEFAULT '',
      website_key TEXT NOT NULL DEFAULT '',
      name_key TEXT NOT NULL,
      location_key TEXT NOT NULL DEFAULT '',
      contact_name TEXT NOT NULL DEFAULT '',
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      relevance TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      sources JSONB NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(sources) = 'array'),
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT prospects_name_location_unique UNIQUE (name_key, location_key)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS prospects_website_unique ON prospects (website_key) WHERE website_key <> '';
    CREATE INDEX IF NOT EXISTS prospects_recent_idx ON prospects (updated_at DESC, id);
    CREATE TABLE IF NOT EXISTS discovery_runs (
      id UUID PRIMARY KEY,
      category TEXT NOT NULL,
      location TEXT NOT NULL,
      keywords TEXT NOT NULL DEFAULT '',
      query TEXT NOT NULL,
      result_limit INTEGER NOT NULL CHECK (result_limit BETWEEN 1 AND 10),
      provider TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
      error_message TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS discovery_runs_recent_idx ON discovery_runs (created_at DESC, id);
    CREATE UNIQUE INDEX IF NOT EXISTS discovery_one_running_idx ON discovery_runs (status) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS discovery_candidates (
      id UUID PRIMARY KEY,
      run_id UUID NOT NULL REFERENCES discovery_runs(id),
      title TEXT NOT NULL,
      url TEXT NOT NULL,
      url_key TEXT NOT NULL,
      snippet TEXT NOT NULL DEFAULT '',
      position INTEGER NOT NULL,
      dismissed BOOLEAN NOT NULL DEFAULT FALSE,
      saved_prospect_id UUID REFERENCES prospects(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (run_id, url_key)
    );
    CREATE INDEX IF NOT EXISTS discovery_candidates_run_idx ON discovery_candidates (run_id, position);
    CREATE TABLE IF NOT EXISTS discovery_assessments (
      id UUID PRIMARY KEY,
      candidate_id UUID NOT NULL REFERENCES discovery_candidates(id),
      status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
      result JSONB,
      error_message TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      completed_at TIMESTAMPTZ
    );
    CREATE UNIQUE INDEX IF NOT EXISTS discovery_assessment_running_idx ON discovery_assessments (candidate_id) WHERE status = 'running';
    CREATE TABLE IF NOT EXISTS outreach_state (
      prospect_id UUID PRIMARY KEY REFERENCES prospects(id),
      research_summary TEXT NOT NULL DEFAULT '',
      contact_role TEXT NOT NULL DEFAULT '',
      contact_source_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','replied','follow_up','closed')),
      follow_up_date DATE,
      notes TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 0 CHECK (version >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE IF NOT EXISTS outreach_drafts (
      id UUID PRIMARY KEY,
      prospect_id UUID NOT NULL REFERENCES prospects(id),
      channel TEXT NOT NULL CHECK (channel IN ('email','linkedin')),
      purpose TEXT NOT NULL DEFAULT '',
      origin TEXT NOT NULL CHECK (origin IN ('manual','ai')),
      status TEXT NOT NULL CHECK (status IN ('running','completed','failed')),
      subject TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      input_key TEXT NOT NULL DEFAULT '',
      source_snapshot JSONB NOT NULL DEFAULT '[]'::jsonb,
      evidence JSONB NOT NULL DEFAULT '[]'::jsonb,
      caveats JSONB NOT NULL DEFAULT '[]'::jsonb,
      model TEXT NOT NULL DEFAULT '',
      error_message TEXT NOT NULL DEFAULT '',
      prospect_version INTEGER NOT NULL,
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS outreach_drafts_prospect_idx ON outreach_drafts(prospect_id,created_at DESC,id);
    CREATE UNIQUE INDEX IF NOT EXISTS outreach_cached_draft_idx ON outreach_drafts(prospect_id,input_key) WHERE origin='ai' AND status IN ('running','completed');
    CREATE UNIQUE INDEX IF NOT EXISTS outreach_one_running_idx ON outreach_drafts(status) WHERE status='running';
    CREATE TABLE IF NOT EXISTS marketing_targets (
      platform TEXT PRIMARY KEY CHECK (platform IN ('youtube','tiktok','instagram','linkedin','telegram')),
      name TEXT NOT NULL,
      baseline INTEGER NOT NULL CHECK (baseline >= 0),
      target INTEGER NOT NULL CHECK (target >= 0)
    );
    CREATE TABLE IF NOT EXISTS marketing_follower_counts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      platform TEXT NOT NULL REFERENCES marketing_targets(platform),
      counted_on DATE NOT NULL,
      followers INTEGER NOT NULL CHECK (followers >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (platform, counted_on)
    );
    CREATE TABLE IF NOT EXISTS marketing_posts (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      post_date DATE NOT NULL,
      platform TEXT NOT NULL CHECK (platform IN ('youtube','tiktok','instagram','linkedin','telegram')),
      piece TEXT NOT NULL CHECK (char_length(piece) BETWEEN 1 AND 200),
      status TEXT NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','posted')),
      views INTEGER CHECK (views IS NULL OR views >= 0),
      likes INTEGER CHECK (likes IS NULL OR likes >= 0),
      comments INTEGER CHECK (comments IS NULL OR comments >= 0),
      tracked_link TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (post_date, platform, piece)
    );
    CREATE INDEX IF NOT EXISTS marketing_posts_date_idx ON marketing_posts (post_date, platform);
    CREATE TABLE IF NOT EXISTS marketing_emails (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      send_date DATE,
      audience TEXT NOT NULL CHECK (audience IN ('International','Ethiopia','Enterprise warm','Enterprise cold')),
      subject TEXT NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
      body TEXT NOT NULL DEFAULT '' CHECK (char_length(body) <= 8000),
      status TEXT NOT NULL DEFAULT 'idea' CHECK (status IN ('idea','planned','sent')),
      sent INTEGER CHECK (sent IS NULL OR sent >= 0),
      opens INTEGER CHECK (opens IS NULL OR opens >= 0),
      clicks INTEGER CHECK (clicks IS NULL OR clicks >= 0),
      signups INTEGER CHECK (signups IS NULL OR signups >= 0),
      unsubscribes INTEGER CHECK (unsubscribes IS NULL OR unsubscribes >= 0),
      tracked_link TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (audience, subject)
    );
  `);
  await seedMarketing(pool);
}

// Real starting data from the campaign plan. Re-running never duplicates or overwrites rows.
const marketingTargetSeeds = [
  ['youtube', 'YouTube', 18200, 22000], ['tiktok', 'TikTok', 8284, 13000], ['instagram', 'Instagram', 7936, 10000],
  ['linkedin', 'LinkedIn', 2000, 3000], ['telegram', 'Telegram', 93, 1500],
] as const;
const marketingPostSeeds: [string, string, string][] = [
  ['2026-12-14', 'tiktok', 'Best-of reel'], ['2026-12-14', 'instagram', 'Best-of reel'], ['2026-12-14', 'telegram', 'Best-of reel'],
  ['2026-12-15', 'linkedin', 'Proof post'],
  ['2026-12-17', 'tiktok', 'Client spotlight'], ['2026-12-17', 'instagram', 'Client spotlight'],
  ['2026-12-17', 'telegram', 'Client spotlight'], ['2026-12-17', 'linkedin', 'Client spotlight'],
  ['2026-12-18', 'tiktok', "How it's made"], ['2026-12-18', 'instagram', "How it's made"], ['2026-12-18', 'telegram', "How it's made"],
];
const marketingEmailSeeds: [string | null, string, string, string, 'idea' | 'planned'][] = [
  ['2026-12-23', 'International', 'Wishing you a creative Christmas', [
    'Hi [name],', '',
    "Thank you for being part of what we're building at EHUDAI. We're a team of storytellers making films, ads, music and visual work, and your support means a lot to us.", '',
    "Got an idea for the holidays? Start it in our dashboard: [link].", '',
    'Merry Christmas from all of us. Ready when you are.', '',
    '[Unsubscribe link]',
  ].join('\n'), 'planned'],
  ['2027-01-05', 'Ethiopia', 'Melkam Genna from EHUDAI', [
    'Hi [name],', '',
    'Happy Genna from all of us at EHUDAI. Thank you for being with us this year.', '',
    'Got an idea for the new year? Start it in our dashboard: [link]. You can pay in birr.', '',
    'Ready when you are.', '',
    '[Unsubscribe link]',
  ].join('\n'), 'planned'],
  [null, 'Enterprise warm', 'Thank-you to past clients and event guests', '', 'idea'],
  [null, 'Enterprise cold', 'Introduction with the Enterprise one-pager', '', 'idea'],
];

async function seedMarketing(pool: Pool) {
  for (const [platform, name, baseline, target] of marketingTargetSeeds) {
    await pool.query('INSERT INTO marketing_targets (platform, name, baseline, target) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [platform, name, baseline, target]);
    await pool.query(`INSERT INTO marketing_follower_counts (platform, counted_on, followers)
      VALUES ($1, DATE '2026-11-26', $2) ON CONFLICT DO NOTHING`, [platform, baseline]);
  }
  for (const [postDate, platform, piece] of marketingPostSeeds) {
    await pool.query('INSERT INTO marketing_posts (post_date, platform, piece) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [postDate, platform, piece]);
  }
  for (const [sendDate, audience, subject, body, status] of marketingEmailSeeds) {
    await pool.query(`INSERT INTO marketing_emails (send_date, audience, subject, body, status)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [sendDate, audience, subject, body, status]);
  }
}
