-- AlterEnum
ALTER TYPE "OrderStatus" ADD VALUE IF NOT EXISTS 'ACCEPTED';

-- DropIndex
DROP INDEX IF EXISTS "orders_status_idx";

-- AlterTable
ALTER TABLE "orders"
  ALTER COLUMN "delivery_address" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "distance_km" DECIMAL(8,3),
  ADD COLUMN IF NOT EXISTS "prep_time_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "travel_time_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "estimated_eta_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "high_value_acknowledged" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "sim_interval_seconds" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS "next_status_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "accepted_at" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "order_confirmations"
  ADD COLUMN IF NOT EXISTS "profile_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "requires_high_value_ack" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "high_value_ack_hash" TEXT,
  ADD COLUMN IF NOT EXISTS "distance_km" DECIMAL(8,3),
  ADD COLUMN IF NOT EXISTS "prep_time_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "travel_time_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "delivery_eta_minutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "invalidated_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "orders_status_next_status_at_idx" ON "orders"("status", "next_status_at");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "order_confirmations_cart_id_invalidated_at_idx" ON "order_confirmations"("cart_id", "invalidated_at");
