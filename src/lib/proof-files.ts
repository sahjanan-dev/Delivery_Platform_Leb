import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

// The photos of the riders, on the server's disk. They show clients' homes, so the folder is never public:
// they are only read through GET /api/orders/:id/proof, by our staff.
// PROOF_DIR must be a disk that survives a new deploy (a Railway volume, for example).
// turbopackIgnore: the folder is known only when the app runs, so the build must not look for it.
function fileAt(name: string): string {
  const dir = path.resolve(/*turbopackIgnore: true*/ process.env.PROOF_DIR || "storage/proofs");
  return path.join(/*turbopackIgnore: true*/ dir, path.basename(name));
}

export async function saveProofFile(name: string, photo: Uint8Array): Promise<void> {
  const file = fileAt(name);
  await mkdir(path.dirname(file), { recursive: true });
  try {
    await writeFile(file, photo, { flag: "wx", flush: true }); // wx: never replaces a photo. flush: really on the disk
  } catch (err) {
    // Half a photo, when the disk is full. EEXIST is another photo, which must stay.
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") await rm(file, { force: true });
    throw err;
  }
}

// null = the file is not there
export async function readProofFile(name: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    return new Uint8Array(await readFile(fileAt(name)));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

// A file that is already gone is fine
export const removeProofFile = (name: string): Promise<void> => rm(fileAt(name), { force: true });
