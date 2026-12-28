-- Migration 0027: Annual Cut Pass Tier Settings (repurposes Founder's Pass engine for homepage hero)
-- Purely additive: zero DROP, DELETE, or TRUNCATE statements. Existing passes remain untouched.

ALTER TABLE public.founder_pass_campaign_settings
  ADD COLUMN IF NOT EXISTS annual_hero_enabled boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS annual_tier1_cuts integer NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS annual_tier1_price numeric NOT NULL DEFAULT 1000,
  ADD COLUMN IF NOT EXISTS annual_tier2_cuts integer NOT NULL DEFAULT 24,
  ADD COLUMN IF NOT EXISTS annual_tier2_price numeric NOT NULL DEFAULT 2000,
  ADD COLUMN IF NOT EXISTS annual_apparel_discount_pct integer NOT NULL DEFAULT 10,
  ADD COLUMN IF NOT EXISTS annual_apparel_discount_items integer NOT NULL DEFAULT 2,
  ADD COLUMN IF NOT EXISTS annual_validity_months integer NOT NULL DEFAULT 12,
  ADD COLUMN IF NOT EXISTS annual_hero_headline text NOT NULL DEFAULT 'A Year of Fresh Cuts.',
  ADD COLUMN IF NOT EXISTS annual_hero_subheadline text NOT NULL DEFAULT 'Pay once upfront. Skip monthly debit orders. Plus 10% off your first 2 clothing pieces.';

ALTER TABLE public.founder_passes
  ADD COLUMN IF NOT EXISTS pass_type text NOT NULL DEFAULT 'founder';
