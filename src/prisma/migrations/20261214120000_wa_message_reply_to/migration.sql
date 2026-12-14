-- Our reply points at the inbound message it answers, at most one reply per message.
-- The reply row is saved as "pending" before it is sent, so a webhook retry from Meta finds it and does not send again.
ALTER TABLE "wa_messages" ADD COLUMN "reply_to_id" INTEGER;

CREATE UNIQUE INDEX "wa_messages_reply_to_id_key" ON "wa_messages"("reply_to_id");

ALTER TABLE "wa_messages" ADD CONSTRAINT "wa_messages_reply_to_id_fkey" FOREIGN KEY ("reply_to_id") REFERENCES "wa_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;
