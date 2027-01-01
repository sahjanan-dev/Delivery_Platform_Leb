import type { Metadata } from "next";
import { MessageBoard } from "./message-board";

// /dispatch/messages: the clients who wait for our staff. The layout checks who is signed in.

export const metadata: Metadata = { title: "Messages" };

export default function Page() {
  return <MessageBoard />;
}
