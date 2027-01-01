-- The inbound messages that are not handled yet are our queue: when to try one again
ALTER TABLE "wa_messages" ADD COLUMN "next_attempt_at" TIMESTAMPTZ(6);

CREATE INDEX "wa_messages_direction_processed_at_idx" ON "wa_messages"("direction", "processed_at");
