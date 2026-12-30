import pg from 'pg';
import type { Pool } from 'pg';
import { readinessItems } from '../modules/marketing/plan.js';

export function openDatabase(connectionString: string) {
  return new pg.Pool({ connectionString, connectionTimeoutMillis: 5000, max: 10, application_name: 'radar-api' });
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
      platform TEXT PRIMARY KEY CHECK (platform IN ('youtube','tiktok','instagram','linkedin','telegram','x')),
      name TEXT NOT NULL,
      baseline INTEGER CHECK (baseline IS NULL OR baseline >= 0),
      target INTEGER CHECK (target IS NULL OR target >= 0)
    );
    CREATE TABLE IF NOT EXISTS buffer_report_snapshots (
      taken_on DATE PRIMARY KEY,
      fetched_at TIMESTAMPTZ NOT NULL,
      report JSONB NOT NULL CHECK (jsonb_typeof(report) = 'object')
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
      platform TEXT NOT NULL CHECK (platform IN ('youtube','tiktok','instagram','linkedin','telegram','x')),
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
    CREATE TABLE IF NOT EXISTS marketing_readiness (
      id TEXT PRIMARY KEY CHECK (char_length(id) BETWEEN 1 AND 60),
      label TEXT NOT NULL,
      sort_order INTEGER NOT NULL,
      done BOOLEAN NOT NULL DEFAULT FALSE,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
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
  await upgradeMarketing(pool);
  await seedMarketing(pool);
  await upgradeActivityLog(pool);
}

// The activity log. The trigger records every follower count change with the old and new number and the connection that made it:
// 'radar-api' for the Social tab, or the name of whatever else (for example psql) changed the table directly.
async function upgradeActivityLog(pool: Pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS radar_events (
      id BIGSERIAL PRIMARY KEY,
      at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      kind TEXT NOT NULL,
      subject TEXT NOT NULL DEFAULT '',
      old_value TEXT,
      new_value TEXT,
      actor TEXT NOT NULL DEFAULT '',
      detail TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS radar_events_at_idx ON radar_events (at DESC);
    CREATE TABLE IF NOT EXISTS radar_heartbeat (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      beat_at TIMESTAMPTZ NOT NULL
    );
    CREATE OR REPLACE FUNCTION radar_log_follower_change() RETURNS trigger LANGUAGE plpgsql AS $fn$
    DECLARE who TEXT := COALESCE(NULLIF(current_setting('application_name', true), ''), session_user);
    BEGIN
      IF TG_OP = 'INSERT' THEN
        INSERT INTO radar_events (kind, subject, new_value, actor)
          VALUES ('follower_added', NEW.platform || ' ' || NEW.counted_on::text, NEW.followers::text, who);
      ELSIF TG_OP = 'UPDATE' THEN
        IF NEW.followers IS DISTINCT FROM OLD.followers THEN
          INSERT INTO radar_events (kind, subject, old_value, new_value, actor)
            VALUES ('follower_changed', NEW.platform || ' ' || NEW.counted_on::text, OLD.followers::text, NEW.followers::text, who);
        END IF;
      ELSE
        INSERT INTO radar_events (kind, subject, old_value, actor)
          VALUES ('follower_removed', OLD.platform || ' ' || OLD.counted_on::text, OLD.followers::text, who);
      END IF;
      RETURN NULL;
    END
    $fn$;
    DROP TRIGGER IF EXISTS radar_follower_log ON marketing_follower_counts;
    CREATE TRIGGER radar_follower_log AFTER INSERT OR UPDATE OR DELETE ON marketing_follower_counts
      FOR EACH ROW EXECUTE FUNCTION radar_log_follower_change();
  `);
}

// Brings an existing marketing schema up to date. Every statement is safe to run again.
const postPlatformValues = "('youtube','tiktok','instagram','linkedin','telegram','x')";
async function upgradeMarketing(pool: Pool) {
  await pool.query(`
    ALTER TABLE marketing_targets ALTER COLUMN baseline DROP NOT NULL, ALTER COLUMN target DROP NOT NULL;
    ALTER TABLE marketing_targets DROP CONSTRAINT IF EXISTS marketing_targets_platform_check;
    ALTER TABLE marketing_targets ADD CONSTRAINT marketing_targets_platform_check CHECK (platform IN ${postPlatformValues});
    ALTER TABLE marketing_posts DROP CONSTRAINT IF EXISTS marketing_posts_platform_check;
    ALTER TABLE marketing_posts ADD CONSTRAINT marketing_posts_platform_check CHECK (platform IN ${postPlatformValues});
    ALTER TABLE buffer_report_snapshots ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'live';
    ALTER TABLE buffer_report_snapshots DROP CONSTRAINT IF EXISTS buffer_report_snapshots_source_check;
    ALTER TABLE buffer_report_snapshots ADD CONSTRAINT buffer_report_snapshots_source_check CHECK (source IN ('live', 'rebuilt'));
    ALTER TABLE buffer_report_snapshots ADD COLUMN IF NOT EXISTS rebuilt_at TIMESTAMPTZ;
    ALTER TABLE marketing_posts ADD COLUMN IF NOT EXISTS content_type TEXT
      CHECK (content_type IS NULL OR content_type IN ('Getting ready','The work','The people','How it''s made','Your turn'));
    ALTER TABLE marketing_posts ADD COLUMN IF NOT EXISTS language TEXT
      CHECK (language IS NULL OR language IN ('English','English + Amharic subtitles','Amharic'));
  `);
  // The Genna email carried a birr sentence the plan only allows once it is confirmed. Remove it from existing rows.
  await pool.query(`UPDATE marketing_emails SET body = REPLACE(body, ' You can pay in birr.', ''), version = version + 1
    WHERE subject = 'Melkam Genna from EHUDAI' AND body LIKE '%You can pay in birr.%'`);
}

// Real starting data from the campaign plan. Re-running never duplicates or overwrites rows.
const marketingTargetSeeds: [string, string, number | null, number | null][] = [
  ['youtube', 'YouTube', 18200, 22000], ['tiktok', 'TikTok', 8284, 13000], ['instagram', 'Instagram', 7936, 10000],
  ['linkedin', 'LinkedIn', 2000, 3000], ['telegram', 'Telegram', 93, 1500],
  // X is a secondary channel with no follower target yet: tracked, never scored.
  ['x', 'X', null, null],
];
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
    'Got an idea for the new year? Start it in our dashboard: [link].', '',
    'Ready when you are.', '',
    '[Unsubscribe link]',
  ].join('\n'), 'planned'],
  [null, 'International', 'Office announcement', '', 'idea'],
  [null, 'International', 'Masterclass registration', '', 'idea'],
  [null, 'International', 'Build it yourself challenge', '', 'idea'],
  [null, 'International', 'Short film release', '', 'idea'],
  [null, 'Enterprise warm', 'Thank-you to past clients and event guests', '', 'idea'],
  [null, 'Enterprise cold', 'Introduction with the Enterprise one-pager', '', 'idea'],
];

// Content type and language follow the plan: Getting ready, The work, The people, How it's made, Your turn;
// English with Amharic subtitles for the international platforms, Amharic for Telegram.
function postClassification(piece: string, platform: string): [string, string] {
  const contentType = piece === "How it's made" ? "How it's made" : 'The work';
  const language = platform === 'telegram' ? 'Amharic' : platform === 'linkedin' ? 'English' : 'English + Amharic subtitles';
  return [contentType, language];
}


async function seedMarketing(pool: Pool) {
  for (const [platform, name, baseline, target] of marketingTargetSeeds) {
    await pool.query('INSERT INTO marketing_targets (platform, name, baseline, target) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING',
      [platform, name, baseline, target]);
    if (baseline !== null) {
      await pool.query(`INSERT INTO marketing_follower_counts (platform, counted_on, followers)
        VALUES ($1, DATE '2026-11-26', $2) ON CONFLICT DO NOTHING`, [platform, baseline]);
    }
  }
  for (const [postDate, platform, piece] of marketingPostSeeds) {
    await pool.query('INSERT INTO marketing_posts (post_date, platform, piece) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [postDate, platform, piece]);
    // Fills the type and language only where they are still empty, so edits are never overwritten.
    const [contentType, language] = postClassification(piece, platform);
    await pool.query(`UPDATE marketing_posts SET content_type = COALESCE(content_type, $4), language = COALESCE(language, $5)
      WHERE post_date = $1 AND platform = $2 AND piece = $3`, [postDate, platform, piece, contentType, language]);
  }
  for (const [index, { key, label }] of readinessItems.entries()) {
    await pool.query('INSERT INTO marketing_readiness (id, label, sort_order) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [key, label, index + 1]);
  }
  for (const [sendDate, audience, subject, body, status] of marketingEmailSeeds) {
    await pool.query(`INSERT INTO marketing_emails (send_date, audience, subject, body, status)
      VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`, [sendDate, audience, subject, body, status]);
  }
}
