-- AlterTable
ALTER TABLE "chat_sessions" ADD COLUMN IF NOT EXISTS "agent_state" JSONB;
