// Next.js calls register() once, when the server starts.
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NEXT_PHASE === "phase-production-build") return;
  const { InboxService } = await import("@/services/inbox-service");
  InboxService.start();
}
