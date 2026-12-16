import type { Metadata } from "next";
import { OrderBoard } from "./order-board";

// /dispatch: the orders, for our staff. The layout checks who is signed in.

export const metadata: Metadata = { title: "Orders" };

export default function Page() {
  return <OrderBoard />;
}
