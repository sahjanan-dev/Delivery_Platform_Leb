import assert from "node:assert/strict";
import { test } from "node:test";
import { detectLanguage } from "@/lib/detect-language";
import { textsFor } from "@/services/bot-texts";

// The bot guesses the client's language from their words. No database needed:  npm test

const cases: [string, string | null][] = [
  ["مرحبا", "ar"],
  ["hi بدي ابعت طرد", "ar"],
  ["marhaba", "ar"],
  ["hi kifak", "ar"],
  ["badde eb3at package", "ar"],
  ["fi ma7al bel Hamra", "ar"],
  ["3am jarrib", "ar"],
  ["hi", "en"],
  ["Hello, I want to send a package", "en"],
  ["I'm in Hamra", "en"],
  ["can you pick up 5kg at 7am", "en"],
  ["Bonjour", "fr"],
  ["Je voudrais envoyer un colis", "fr"],
  // These do not tell the language, so the client keeps theirs
  ["ok", null],
  ["merci", null],
  ["thanks", null],
  ["123", null],
  ["5kg", null],
  ["Samsung a52", null],
  ["iphone8", null],
  ["👍", null],
  ["", null],
];
for (const [words, language] of cases) {
  test(`"${words}" -> ${language ?? "not known"}`, () => assert.equal(detectLanguage(words), language));
}

test("every button title fits WhatsApp's 20 characters, in each language", () => {
  for (const language of ["en", "ar", "fr"] as const) {
    const t = textsFor(language);
    for (const title of [t.sendPackage, t.buyBring, t.talkToUs, t.confirm, t.decline, t.openForm]) {
      assert.ok(title.length <= 20, `${language}: ${title}`);
    }
  }
});

test("a client whose language is not known gets English", () => {
  assert.equal(textsFor(null), textsFor("en"));
});
