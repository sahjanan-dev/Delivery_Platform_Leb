import { redirect } from "next/navigation";

// /: there is no public page yet, so our staff go straight to the orders (/dispatch sends them to /login if needed).
// Clients and riders never come here: they open the private link they were sent.
export default function Page() {
  redirect("/dispatch");
}
