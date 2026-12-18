import { isFinished, needsPrice, statusWords, type Order } from "./orders-api";

export function StatusBadge({ order }: { order: Order }) {
  const color = needsPrice(order)
    ? "bg-amber-100 text-amber-900"
    : isFinished(order)
      ? "bg-zinc-200 text-zinc-700"
      : order.status === "quote"
        ? "bg-sky-100 text-sky-900"
        : "bg-emerald-100 text-emerald-900";
  return (
    <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${color}`}>{statusWords(order)}</span>
  );
}
