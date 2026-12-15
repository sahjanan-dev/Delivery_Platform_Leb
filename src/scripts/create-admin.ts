import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { hashPassword } from "better-auth/crypto";
import { prisma } from "@/lib/prisma";
import { createAccountSchema } from "@/types/account-types";
import { createUserSchema } from "@/types/user-types";

// Makes the first admin, who can then add the other users. Run it in a terminal: npm run create-admin
// For an email that already exists it makes that user an admin and sets a new password.
// The password is typed here and never shown; only its hash is saved.

// Shows the questions, but not what is typed while `hidden` is true
let hidden = false;
const output = new Writable({
  write(chunk, _encoding, done) {
    if (!hidden) process.stdout.write(chunk);
    done();
  },
});
const terminal = createInterface({ input: process.stdin, output, terminal: true });

async function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  hidden = true;
  const answer = await terminal.question("");
  hidden = false;
  process.stdout.write("\n");
  return answer;
}

async function main(): Promise<void> {
  const { hostname, port, pathname } = new URL(process.env.DATABASE_URL ?? "");
  console.log(`Database: ${hostname}:${port || 5432}${pathname}`);

  const input = createUserSchema.parse({
    name: await terminal.question("Name: "),
    email: (await terminal.question("Email: ")).trim(),
    role: "ADMIN",
  });

  const existing = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true, role: true } });
  if (existing) {
    const yes = await terminal.question(
      `${input.email} already exists (${existing.role}). Make them an admin with a new password? (y/N) `,
    );
    if (yes.trim().toLowerCase() !== "y") return console.log("Nothing was changed.");
  }

  const id = existing?.id ?? randomUUID();
  const typed = await askHidden("Password (at least 8 characters): ");
  if (typed !== (await askHidden("Password again: "))) throw new Error("The two passwords are not the same.");
  const account = createAccountSchema.parse({
    userId: id,
    providerId: "credential",
    accountId: id,
    password: typed,
  });
  const password = await hashPassword(account.password!); // required for "credential" by the schema

  await prisma.$transaction(async (tx) => {
    await tx.user.upsert({
      where: { id },
      create: { id, ...input },
      update: { name: input.name, role: input.role, banned: false, updatedAt: new Date() },
    });
    const { count } = await tx.account.updateMany({
      where: { userId: id, providerId: "credential" },
      data: { password, updatedAt: new Date() },
    });
    if (count === 0) {
      await tx.account.create({
        data: { id: randomUUID(), userId: id, providerId: "credential", accountId: id, password },
      });
    }
    await tx.session.deleteMany({ where: { userId: id } }); // a new password signs the old logins out
  });
  console.log(`Done. ${input.email} can sign in at /login`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(async () => {
    terminal.close();
    await prisma.$disconnect();
  });
