// Next.js needs this file to create the URL /api/whatsapp/webhook.
// The real code is in src/routes/whatsapp-route.ts
import { WhatsappRoute } from "@/routes/whatsapp-route";


// GET: Meta checks the webhook URL once, when you save it.
//  We return the challenge if the verify token matches.
export const GET = WhatsappRoute.verify;

// POST: Meta sends every new message here. 
// We check the signature, find or create the client, then reply.
export const POST = WhatsappRoute.receive;
