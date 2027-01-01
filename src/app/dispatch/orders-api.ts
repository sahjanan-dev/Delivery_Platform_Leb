import { useEffect, useState } from "react";
import type { CancelReason, OrderStatus } from "@/app/generated/prisma/enums";
import type { OrderDetail, OrderWithNames, RiderLink } from "@/types/order-type";
import type { RiderWithLoad } from "@/types/rider-type";

// What the order board and the riders screen share: the calls to /api/orders (docs/api/orders.md) and /api/riders
// (docs/api/riders.md), the types of their answers
// and the words shown for statuses and reasons.

// ---------- Types ----------

// What a type of ours becomes once it has travelled as JSON: dates and BigInts arrive as texts
export type Json<T> = T extends Date | bigint ? string : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

export type Order = Json<OrderWithNames>;
export type OrderWithHistory = Json<OrderDetail>;
export type { RiderLink };
export type Changed = { order: Order; clientTold: boolean | null; riderLink?: RiderLink };
export type Rider = Json<RiderWithLoad>;

export type ApiError = { code: string; message: string };
export type ApiResult<T> = { ok: true; data: T } | { ok: false; error: ApiError };

// ---------- Calls ----------

// No body -> GET. With a body -> POST, or PATCH when asked.
// Never throws: no network and an answer that is not JSON become the code "OTHER".
// Signed out meanwhile -> the login page.
export async function callApi<T>(
  url: string,
  body?: unknown,
  method: "POST" | "PATCH" = "POST",
): Promise<ApiResult<T>> {
  try {
    const res = await fetch(
      url,
      body === undefined
        ? { cache: "no-store" }
        : { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
    );
    // A full page load, so no order stays in the browser's memory
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    if (res.status === 401) window.location.assign("/login");
    const data = await res.json();
    if (res.ok) return { ok: true, data };
    const details: { message: string }[] = data?.error?.details ?? [];
    return {
      ok: false,
      error: {
        code: data?.error?.code ?? "OTHER",
        // "Invalid input" alone does not help: say which rule was broken
        message: details.map((d) => d.message).join(". ") || (data?.error?.message ?? "Something went wrong."),
      },
    };
  } catch {
    return { ok: false, error: { code: "OTHER", message: "We can't reach the server. Check your connection." } };
  }
}

const REFRESH_MS = 15_000;

// Loads a url, then again every 15 seconds while the browser tab is visible, and when it becomes visible again.
// A new `version` loads it again at once: the board raises it after each change.
// If a refresh fails, the last data stays on the screen next to the error.
export function useLive<T>(url: string, version: number) {
  const [state, setState] = useState<{ url: string; data: T | null; error: ApiError | null } | null>(null);

  useEffect(() => {
    let latest = 0; // a slow old answer must not replace a newer one
    async function load() {
      const call = ++latest;
      const result = await callApi<T>(url);
      if (call !== latest) return;
      setState((old) =>
        result.ok
          ? { url, data: result.data, error: null }
          : { url, data: old?.url === url ? old.data : null, error: result.error },
      );
    }
    const loadIfVisible = () => {
      if (!document.hidden) void load();
    };
    void load();
    const timer = setInterval(loadIfVisible, REFRESH_MS);
    document.addEventListener("visibilitychange", loadIfVisible);
    return () => {
      latest = -1;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", loadIfVisible);
    };
  }, [url, version]);

  const current = state?.url === url ? state : null; // after the url changed, the old data is not shown
  return { data: current?.data ?? null, error: current?.error ?? null };
}

// ---------- Words ----------

export const CANCEL_REASONS: Record<CancelReason, string> = {
  client_asked: "The client asked",
  client_declined: "The client refused the price",
  client_unreachable: "The client can't be reached",
  duplicate: "Duplicate order",
  wrong_details: "Wrong details",
  no_rider: "No rider available",
  other: "Other",
};

const STATUS_WORDS: Record<OrderStatus, string> = {
  quote: "Waiting for client",
  new: "Needs a rider",
  assigned: "Assigned",
  picked_up: "Picked up",
  delivered: "Delivered",
  failed: "Failed",
  cancelled: "Cancelled",
};

// A quote without a price waits for us, not for the client
export const needsPrice = (order: Order) => order.status === "quote" && order.priceUsd === null;
export const statusWords = (order: Order) => (needsPrice(order) ? "Needs a price" : STATUS_WORDS[order.status]);
export const isFinished = (order: Order) => ["delivered", "failed", "cancelled"].includes(order.status);

export const serviceWords = (order: Order) =>
  order.service === "errand" ? "Buy & bring" : order.size ? `Package (${order.size})` : "Package";

export const clientName = (order: Order) =>
  order.client ? (order.client.name ?? order.client.profileName ?? `+${order.client.waId}`) : "No client";

export const placeName = (order: Order, side: "pickup" | "dropoff") =>
  (side === "pickup" ? order.pickupArea : order.dropoffArea)?.name ?? order[side].zone ?? (order[side].lat === null ? "No pin" : "Unknown area");

export const timeWords = (date: string) =>
  new Date(date).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
