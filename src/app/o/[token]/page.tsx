import { Suspense } from "react";
import type { Metadata } from "next";
import { OrderForm } from "./order-form";

// The page behind the private link the bot sends on WhatsApp: /o/:token
// It only reads the token; the form itself loads and sends its data through /api/order-forms/:token.

export const metadata: Metadata = {
  title: "Your order",
  description: "Fill in your delivery order",
  robots: { index: false, follow: false }, // a private link must never be in a search engine
};

async function Form({ params }: { params: PageProps<"/o/[token]">["params"] }) {
  const { token } = await params;
  return <OrderForm token={token} />;
}

export default function Page({ params }: PageProps<"/o/[token]">) {
  return (
    <Suspense>
      <Form params={params} />
    </Suspense>
  );
}
