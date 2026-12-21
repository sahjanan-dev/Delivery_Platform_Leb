import { prisma } from "@/lib/prisma";
import { normalizePhone } from "@/lib/phone";

// One-time fix: old client numbers were saved as typed ("70123456", "03 123 456") instead of with the country
// code ("96170123456"), so searching with the full number does not find them and staff add the client again.
//
//   npx tsx src/scripts/fix-client-phones.ts          -> only shows what it would change (nothing is saved)
//   npx tsx src/scripts/fix-client-phones.ts --apply  -> saves the changes
//
// It looks at clients.wa_id and client_phones.phone. A number is changed only when normalizePhone (the rule the
// app uses for new numbers) gives another value. A foreign WhatsApp id ("33612345678") is left as it is.
// When the new number already belongs to another client (or two old numbers become the same), nothing is
// changed for that number: the clients are listed as duplicates, for our staff to merge by hand.

const apply = process.argv.includes("--apply");

type Change = { table: "clients" | "client_phones"; id: number; clientId: number; from: string; to: string };

const [clients, phones] = await Promise.all([
  prisma.client.findMany({
    where: { NOT: { waId: { startsWith: "erased-" } } },
    select: { id: true, waId: true },
  }),
  prisma.clientPhone.findMany({ select: { id: true, clientId: true, phone: true } }),
]);

const changes: Change[] = [];
for (const c of clients) {
  const to = normalizePhone(c.waId);
  if (to && to !== c.waId) changes.push({ table: "clients", id: c.id, clientId: c.id, from: c.waId, to });
}
for (const p of phones) {
  const to = normalizePhone(p.phone);
  if (to && to !== p.phone) changes.push({ table: "client_phones", id: p.id, clientId: p.clientId, from: p.phone, to });
}

// Who has each number after the change: the numbers that stay, then the new ones
const owners = new Map<string, Set<number>>(); // number -> client ids
const own = (number: string, clientId: number) => owners.set(number, (owners.get(number) ?? new Set()).add(clientId));
const changed = new Set(changes.map((c) => `${c.table}:${c.id}`));
for (const c of clients) if (!changed.has(`clients:${c.id}`)) own(c.waId, c.id);
for (const p of phones) if (!changed.has(`client_phones:${p.id}`)) own(p.phone, p.clientId);
for (const c of changes) own(c.to, c.clientId);

// Same table, same number twice -> the unique index would refuse it. Another client with the number -> duplicate.
const taken = (c: Change) =>
  (owners.get(c.to)?.size ?? 0) > 1 ||
  changes.some((o) => o !== c && o.table === c.table && o.to === c.to) ||
  (c.table === "clients" ? clients.some((x) => x.waId === c.to) : phones.some((x) => x.phone === c.to));
const safe = changes.filter((c) => !taken(c));
const blocked = changes.filter((c) => taken(c));

console.log(apply ? "Saving the changes.\n" : "Dry run: nothing is saved. Add --apply to save.\n");
console.log(`Numbers to change: ${safe.length}`);
for (const c of safe) console.log(`  ${c.table.padEnd(13)} #${String(c.id).padEnd(6)} client ${String(c.clientId).padEnd(6)} ${c.from} -> ${c.to}`);

// The duplicates, grouped by number, with what helps to choose which client to keep
const duplicateNumbers = [...new Set(blocked.map((c) => c.to))];
console.log(`\nDuplicates (not changed, merge them by hand): ${duplicateNumbers.length}`);
for (const number of duplicateNumbers) {
  const ids = [...(owners.get(number) ?? [])];
  const rows = await prisma.client.findMany({
    where: { id: { in: ids } },
    select: {
      id: true,
      waId: true,
      name: true,
      profileName: true,
      createdAt: true,
      erasedAt: true,
      _count: { select: { orders: true, Addresses: true } },
    },
    orderBy: { id: "asc" },
  });
  console.log(`  ${number}`);
  for (const r of rows) {
    const name = r.name ?? r.profileName ?? "(no name)";
    console.log(
      `    client ${String(r.id).padEnd(6)} wa_id ${r.waId.padEnd(14)} ${name.padEnd(24)} ` +
        `${r._count.orders} orders, ${r._count.Addresses} addresses, added ${r.createdAt.toISOString().slice(0, 10)}` +
        (r.erasedAt ? " (erased)" : ""),
    );
  }
}

if (apply && safe.length > 0) {
  // Each row is changed only if it still has the old number, all in one transaction
  await prisma.$transaction(
    safe.map((c) =>
      c.table === "clients"
        ? prisma.client.updateMany({ where: { id: c.id, waId: c.from }, data: { waId: c.to } })
        : prisma.clientPhone.updateMany({ where: { id: c.id, phone: c.from }, data: { phone: c.to } }),
    ),
  );
  console.log(`\nSaved ${safe.length} numbers.`);
}

await prisma.$disconnect();
