import { Suspense } from "react";
import type { Metadata } from "next";
import { RiderOrder } from "./rider-order";

// The page behind a rider's private link: /r/:token
// It only reads the token; the order is loaded and changed through /api/rider-orders/:token.

export const metadata: Metadata = {
  title: "Delivery",
  description: "Your delivery",
  robots: { index: false, follow: false }, // a private link must never be in a search engine
  referrer: "no-referrer", // the link is a secret: never tell it to the sites we link to (the map)
};

async function Order({ params }: { params: PageProps<"/r/[token]">["params"] }) {
  const { token } = await params;
  return <RiderOrder token={token} />;
}

export default function Page({ params }: PageProps<"/r/[token]">) {
  return (
    <Suspense>
      <Order params={params} />
    </Suspense>
  );
}
