import type { Language } from "@/app/generated/prisma/enums";

// Guesses the language of a WhatsApp message, so the bot answers in the one the client writes in:
//   Arabic letters, or Arabic in Latin letters ("marhaba", "badde eb3at") -> ar
//   French or English words                                                 -> fr, en
// null when the message does not tell ("ok", "123", an emoji): the client keeps the language they had.

// Only words that tell the languages apart. Left out on purpose, because everybody in Lebanon uses them in any
// language: merci, please, thanks, ok, delivery, order, package.
const WORDS: Record<Language, Set<string>> = {
  ar: new Set(
    `marhaba mrhaba ahla ahlan hala salam salem kifak kifik kifkon keefak shu shou chou sho badde baddi bade badi
    bedde baddak baddna yalla habibi wein wen lesh leish hayda hayde enta ente addeh tawsil ktir samaht 3am 3a ma3 mni7`.split(/\s+/),
  ),
  fr: new Set(
    `bonjour bonsoir salut coucou oui je vous nous veux voudrais envoyer colis livraison livrer acheter combien
    est pour avec une les des mon ma besoin comment quand`.split(/\s+/),
  ),
  en: new Set(
    `hi hello hey good morning evening the i i'm you we want need send buy bring how much what where when is are my
    can could would from yes`.split(/\s+/),
  ),
};

// The digits that stand for Arabic letters inside a word: "ma7al", "2eltellak". Not "5kg", "2nd", "7am" or "a52".
const ARABIZI = /^(?=.*[a-z].*[a-z])(?=.*[23578][a-z])[a-z23578']{3,}$/;
const NUMBER_WITH_UNIT = /^\d+[a-z]{1,2}$/;
const isArabizi = (word: string) => ARABIZI.test(word) && !NUMBER_WITH_UNIT.test(word);

export function detectLanguage(text: string): Language | null {
  if (/\p{Script=Arabic}/u.test(text)) return "ar";

  const words = text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "") // é -> e
    .replace(/’/g, "'")
    .split(/[^a-z0-9']+/)
    .filter(Boolean);
  const score = (language: Language) =>
    words.filter((word) => WORDS[language].has(word) || (language === "ar" && isArabizi(word))).length;

  // On a tie the first one wins: "hi kifak" is Arabic, because "hi" is said in every language
  let best: { language: Language; points: number } | null = null;
  for (const language of ["ar", "fr", "en"] as const) {
    const points = score(language);
    if (points > (best?.points ?? 0)) best = { language, points };
  }
  return best?.language ?? null;
}
