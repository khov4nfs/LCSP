-- Completed usage must not block a customer while a tariff issue awaits Admin review.
-- This additive state separates physical completion from financial settlement; no historical usage or price is rewritten.
ALTER TYPE "AdmissionState" ADD VALUE IF NOT EXISTS 'PRICING_PENDING';
