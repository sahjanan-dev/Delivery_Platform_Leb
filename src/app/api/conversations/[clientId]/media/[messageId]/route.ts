// Next.js needs this file to create the URL /api/conversations/:clientId/media/:messageId
// The real code is in src/routes/conversation-route.ts
import { ConversationRoute } from "@/routes/conversation-route";

export const GET = ConversationRoute.media;
