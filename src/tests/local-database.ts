// The tests write to the database, so they refuse any that is not on this computer
export function requireLocalDatabase(): void {
  const { hostname } = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
    throw new Error("This is not a database on this computer. The tests are only for local use.");
  }
}
