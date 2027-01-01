import { prisma } from "@/lib/prisma";
import { ZoneRepository } from "@/repository/zone-repository";
import { ZonePriceRepository } from "@/repository/zonePrice-repository";

// Adds the five zones and the prices of the proposal:  npm run setup-zones
//
// Safe to run again: a zone or a price that exists is left as it is, so the prices an admin changed are kept.
//
// !! The borders are only a sketch, drawn by hand to try the prices. The manager has to confirm them before a real
// !! client pays one of these prices, so the script accepts only a database on this computer.

type Position = [lng: number, lat: number];

// Corners that two zones share are named, so the zones touch without overlapping and without a gap
const RIVER_MOUTH: Position = [35.538, 33.905]; // A, C
const TAYOUNEH: Position = [35.519, 33.868]; // A, B, C
const SOUTH_BEACH: Position = [35.478, 33.868]; // A, B
const HADATH: Position = [35.533, 33.833]; // B, C
const KHALDE_SEA: Position = [35.455, 33.79]; // B, E
const KHALDE_HILL: Position = [35.52, 33.79]; // B, E
const DORA_SEA: Position = [35.555, 33.91]; // C, D
const FANAR: Position = [35.6, 33.88]; // C, D

const ZONES: { code: string; name: string; corners: Position[] }[] = [
  {
    code: "A",
    name: "Beirut city",
    corners: [SOUTH_BEACH, [35.465, 33.885], [35.465, 33.905], [35.49, 33.91], RIVER_MOUTH, [35.535, 33.89], [35.528, 33.877], TAYOUNEH],
  },
  {
    code: "B",
    name: "Southern suburbs",
    corners: [SOUTH_BEACH, TAYOUNEH, [35.523, 33.85], HADATH, KHALDE_HILL, KHALDE_SEA, [35.47, 33.83]],
  },
  {
    code: "C",
    name: "Eastern suburbs",
    corners: [RIVER_MOUTH, DORA_SEA, FANAR, [35.59, 33.855], [35.555, 33.825], HADATH, [35.523, 33.85], TAYOUNEH, [35.528, 33.877], [35.535, 33.89]],
  },
  {
    code: "D",
    name: "Metn coast",
    corners: [DORA_SEA, [35.575, 33.935], [35.585, 33.957], [35.612, 33.957], [35.625, 33.93], FANAR],
  },
  {
    code: "E",
    name: "South coast",
    corners: [KHALDE_SEA, KHALDE_HILL, [35.5, 33.73], [35.45, 33.65], [35.39, 33.65]],
  },
];

// USD, from the proposal (page 7). A row is the pickup zone, a column the drop-off zone.
const PRICES: Record<string, number[]> = {
  //  A  B  C  D  E
  A: [3, 4, 5, 7, 10],
  B: [4, 3, 5, 7, 7],
  C: [5, 5, 3, 5, 7],
  D: [7, 7, 5, 3, 10],
  E: [10, 7, 7, 10, 3],
};

async function main(): Promise<void> {
  const { hostname } = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("This is not a database on this computer, and the zone borders are not confirmed yet.");
  }

  for (const { code, name, corners } of ZONES) {
    if (await ZoneRepository.findByCode(code)) {
      console.log(`Zone ${code} exists: left as it is`);
      continue;
    }
    await ZoneRepository.create({ code, name, geometry: { type: "Polygon", coordinates: [[...corners, corners[0]]] } });
    console.log(`Zone ${code} added: ${name}`);
  }

  let added = 0;
  for (const [fromZone, row] of Object.entries(PRICES)) {
    for (const [i, price] of row.entries()) {
      const key = { fromZone, toZone: ZONES[i].code };
      if (await ZonePriceRepository.findByKey(key)) continue;
      await ZonePriceRepository.create({ ...key, priceUsd: String(price) });
      added++;
    }
  }
  console.log(`${added} prices added, ${ZONES.length ** 2 - added} were there already`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
