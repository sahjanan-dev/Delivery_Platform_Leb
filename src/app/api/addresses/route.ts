// Next.js needs this file to create the URL /api/addresses.
// The real code is in src/routes/address-route.ts
import { AddressRoute } from "@/routes/address-route";

export const GET = AddressRoute.list;
export const POST = AddressRoute.create;
