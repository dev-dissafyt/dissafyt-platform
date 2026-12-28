-- Migration 0028: Track first N discounted clothing pieces per Annual Cut Pass
-- Purely additive: zero DROP, DELETE, or TRUNCATE statements.

ALTER TABLE public.founder_passes
  ADD COLUMN IF NOT EXISTS apparel_discount_items_used integer NOT NULL DEFAULT 0;
