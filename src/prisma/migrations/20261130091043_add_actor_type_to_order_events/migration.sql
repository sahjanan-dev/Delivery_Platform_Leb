/*
  Warnings:

  - Added the required column `actor_type` to the `order_events` table without a default value. This is not possible if the table is not empty.

*/
-- AlterEnum
ALTER TYPE "ActorType" ADD VALUE 'system';

-- AlterTable
ALTER TABLE "order_events" ADD COLUMN "actor_type" "ActorType";
UPDATE "order_events" SET "actor_type" = CASE
  WHEN "actor_user_id"  IS NOT NULL THEN 'user'::"ActorType"
  WHEN "actor_rider_id" IS NOT NULL THEN 'rider'::"ActorType"
  ELSE 'system'::"ActorType"
END;
ALTER TABLE "order_events" ALTER COLUMN "actor_type" SET NOT NULL;