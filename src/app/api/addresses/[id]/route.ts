// Next.js needs this file to create the URL /api/addresses/:id
// The real code is in src/routes/address-route.ts
import { AddressRoute } from "@/routes/address-route";

export const GET = AddressRoute.getById;
export const PATCH = AddressRoute.update;
export const DELETE = AddressRoute.delete;
