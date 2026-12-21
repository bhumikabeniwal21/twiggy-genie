-- Non-destructive migration for collaborative group ordering (Phase 10B)
-- Creates enums, group_orders, group_members, group_cart_items, and group_order_confirmations.

DO $$ BEGIN
  CREATE TYPE "GroupOrderStatus" AS ENUM ('OPEN', 'CHECKOUT_READY', 'PLACED', 'CLOSED');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$ BEGIN
  CREATE TYPE "GroupMemberRole" AS ENUM ('HOST', 'PARTICIPANT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "group_orders" (
  "id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "host_user_id" TEXT NOT NULL,
  "restaurant_id" TEXT NOT NULL,
  "delivery_city" TEXT NOT NULL,
  "delivery_address" TEXT,
  "group_budget_limit" INTEGER,
  "invite_token_hash" TEXT,
  "invite_enabled" BOOLEAN NOT NULL DEFAULT true,
  "invite_expires_at" TIMESTAMP(3),
  "invite_revoked_at" TIMESTAMP(3),
  "status" "GroupOrderStatus" NOT NULL DEFAULT 'OPEN',
  "placed_order_id" TEXT,
  "closed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "group_orders_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "group_orders_host_user_id_fkey" FOREIGN KEY ("host_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "group_orders_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "group_orders_placed_order_id_fkey" FOREIGN KEY ("placed_order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "group_orders_invite_token_hash_key" ON "group_orders"("invite_token_hash");
CREATE UNIQUE INDEX IF NOT EXISTS "group_orders_placed_order_id_key" ON "group_orders"("placed_order_id");
CREATE INDEX IF NOT EXISTS "group_orders_host_user_id_created_at_idx" ON "group_orders"("host_user_id", "created_at");
CREATE INDEX IF NOT EXISTS "group_orders_status_idx" ON "group_orders"("status");

CREATE TABLE IF NOT EXISTS "group_members" (
  "id" TEXT NOT NULL,
  "group_order_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "role" "GroupMemberRole" NOT NULL DEFAULT 'PARTICIPANT',
  "display_name" TEXT NOT NULL,
  "contribution_budget" INTEGER,
  "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "left_at" TIMESTAMP(3),

  CONSTRAINT "group_members_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "group_members_group_order_id_fkey" FOREIGN KEY ("group_order_id") REFERENCES "group_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "group_members_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "group_members_group_order_id_user_id_key" ON "group_members"("group_order_id", "user_id");
CREATE INDEX IF NOT EXISTS "group_members_user_id_idx" ON "group_members"("user_id");

CREATE TABLE IF NOT EXISTS "group_cart_items" (
  "id" TEXT NOT NULL,
  "group_order_id" TEXT NOT NULL,
  "member_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "dish_id" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL,
  "unit_price" INTEGER NOT NULL,
  "special_instructions" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "group_cart_items_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "group_cart_items_group_order_id_fkey" FOREIGN KEY ("group_order_id") REFERENCES "group_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "group_cart_items_member_id_fkey" FOREIGN KEY ("member_id") REFERENCES "group_members"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "group_cart_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "group_cart_items_dish_id_fkey" FOREIGN KEY ("dish_id") REFERENCES "dishes"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "group_cart_items_group_order_id_member_id_dish_id_key" ON "group_cart_items"("group_order_id", "member_id", "dish_id");
CREATE INDEX IF NOT EXISTS "group_cart_items_group_order_id_idx" ON "group_cart_items"("group_order_id");
CREATE INDEX IF NOT EXISTS "group_cart_items_member_id_idx" ON "group_cart_items"("member_id");

CREATE TABLE IF NOT EXISTS "group_order_confirmations" (
  "id" TEXT NOT NULL,
  "group_order_id" TEXT NOT NULL,
  "host_user_id" TEXT NOT NULL,
  "order_id" TEXT,
  "token_hash" TEXT NOT NULL,
  "group_cart_hash" TEXT NOT NULL,
  "allocations_hash" TEXT NOT NULL,
  "constraints_hash" TEXT NOT NULL,
  "quoted_total" INTEGER NOT NULL,
  "host_budget_limit" INTEGER,
  "requires_high_value_ack" BOOLEAN NOT NULL DEFAULT false,
  "high_value_ack_hash" TEXT,
  "guardrail_log" JSONB,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "invalidated_at" TIMESTAMP(3),
  "consumed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "group_order_confirmations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "group_order_confirmations_group_order_id_fkey" FOREIGN KEY ("group_order_id") REFERENCES "group_orders"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "group_order_confirmations_host_user_id_fkey" FOREIGN KEY ("host_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "group_order_confirmations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "group_order_confirmations_order_id_key" ON "group_order_confirmations"("order_id");
CREATE UNIQUE INDEX IF NOT EXISTS "group_order_confirmations_token_hash_key" ON "group_order_confirmations"("token_hash");
CREATE INDEX IF NOT EXISTS "group_order_confirmations_group_order_id_invalidated_at_idx" ON "group_order_confirmations"("group_order_id", "invalidated_at");
CREATE INDEX IF NOT EXISTS "group_order_confirmations_host_user_id_expires_at_idx" ON "group_order_confirmations"("host_user_id", "expires_at");
