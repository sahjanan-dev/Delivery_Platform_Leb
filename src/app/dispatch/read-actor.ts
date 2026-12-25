import { cache } from "react";
import { headers } from "next/headers";
import { getUserActor } from "@/lib/get-actor";
import { AppException } from "@/exceptions/app-exception";
import type { UserActor } from "@/types/actor-types";

// The signed-in user, or why they can't come in.
// cache: the layout and the page both ask, and the database is read once per request.
export const readActor = cache(async (): Promise<UserActor | AppException> => {
  const requestHeaders = await headers();
  try {
    return await getUserActor({ headers: requestHeaders });
  } catch (err) {
    if (err instanceof AppException) return err;
    throw err;
  }
});
