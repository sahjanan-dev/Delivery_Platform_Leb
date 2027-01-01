import type { Language, ParcelSize, ServiceType } from "@/app/generated/prisma/enums";

// Every text the bot sends, in the three languages a client can have.
// WhatsApp's limit: a button's title has 20 characters at most.
//
// Arabic: a message starts with an Arabic word, so WhatsApp lays it out from the right. Names can be in Latin
// letters, so they go through apart(): otherwise they mix up the order of the words around them. No arrows: "→"
// would point the wrong way.

const apart = (name: string) => `\u2068${name}\u2069`;

export type QuoteText = {
  orderId: number;
  service: ServiceType;
  size: ParcelSize | null;
  from: string | null; // the area's name, null when we don't know it
  to: string | null;
  priceUsd: string;
};

const en = {
  sendPackage: "Send a package",
  buyBring: "Buy & bring",
  talkToUs: "Talk to us",
  confirm: "Confirm",
  decline: "No, thanks",
  openForm: "Fill in the order",

  menu: (name: string | null) => `${name ? `Hi ${name}` : "Hi"} 👋 What can we do for you?`,
  form: (service: ServiceType, hours: number) =>
    (service === "errand"
      ? "Tell us what to buy, from where, and where to bring it."
      : "Tell us where to pick up your package and where to deliver it.") +
    `\n\nThe link works once, for ${hours} hours.`,
  human: "Sure! Someone from our team will reply to you here.",
  media: "Got it 👍 Someone from our team will look at it and reply to you here.",

  quote: ({ orderId, service, size, from, to, priceUsd }: QuoteText) =>
    `Order #${orderId}\n` +
    `${service === "errand" ? "Buy & bring" : size ? `Package (${size})` : "Package"}: ` +
    `${from ?? "your pickup point"} → ${to ?? "your dropoff point"}\n` +
    `Delivery fee: $${priceUsd}\n\n` +
    "Tap Confirm and we'll find you a rider.",
  priceChanged: "The price has changed.",
  priceLater: (id: number) => `We got your order #${id}. Our team will send you the price here soon.`,

  confirmed: (id: number) => `Order #${id} is confirmed ✅ We're finding you a rider.`,
  alreadyConfirmed: (id: number) => `Order #${id} is already confirmed.`,
  tooLateToDecline: (id: number) => `Order #${id} is already confirmed. To change it, talk to our team.`,
  declined: (id: number) => `Order #${id} is cancelled. Need anything else?`,
  cancelled: (id: number) => `Order #${id} was cancelled. Questions? Talk to our team.`,

  assigned: (id: number, rider: string | null) =>
    `Order #${id}: ${rider ?? "A rider"} will deliver your order 🛵 We'll message you once it's picked up.`,
  pickedUp: (id: number) => `Order #${id} is picked up and on its way 📦`,
  delivered: (id: number) => `Order #${id} is delivered ✅ Thank you!`,
  failed: (id: number) =>
    `Order #${id}: we're sorry, we couldn't deliver it. Our team will contact you about what comes next.`,
  retry: (id: number, failedId: number, priceUsd: string) =>
    `We're trying order #${failedId} again. Its new number is #${id}.\nDelivery fee: $${priceUsd}`,
};

export type BotTexts = typeof en;

const AR_SIZES: Record<ParcelSize, string> = { S: "صغير", M: "وسط", L: "كبير" };
const ar: BotTexts = {
  sendPackage: "إرسال طرد",
  buyBring: "شراء وتوصيل",
  talkToUs: "تحدث معنا",
  confirm: "تأكيد",
  decline: "لا، شكراً",
  openForm: "تعبئة الطلب",

  menu: (name) => `مرحباً${name ? ` ${apart(name)}` : ""} 👋 كيف يمكننا مساعدتك؟`,
  form: (service, hours) =>
    (service === "errand"
      ? "أخبرنا ماذا نشتري، ومن أين، وإلى أين نوصله."
      : "أخبرنا من أين نستلم الطرد وإلى أين نوصله.") + `\n\nالرابط يعمل مرة واحدة، لمدة ${hours} ساعات.`,
  human: "بالتأكيد! سيرد عليك أحد أفراد فريقنا هنا.",
  media: "وصلتنا رسالتك 👍 سيطّلع عليها أحد أفراد فريقنا ويرد عليك هنا.",

  quote: ({ orderId, service, size, from, to, priceUsd }) =>
    `الطلب #${orderId}\n` +
    `${service === "errand" ? "شراء وتوصيل" : size ? `طرد (${AR_SIZES[size]})` : "طرد"}: ` +
    `من ${from ? apart(from) : "نقطة الاستلام"} إلى ${to ? apart(to) : "نقطة التسليم"}\n` +
    `رسم التوصيل: ${apart(`$${priceUsd}`)}\n\n` +
    "اضغط «تأكيد» لنبحث لك عن سائق.",
  priceChanged: "لقد تغيّر السعر.",
  priceLater: (id) => `وصلنا طلبك #${id}. سيرسل لك فريقنا السعر هنا قريباً.`,

  confirmed: (id) => `تم تأكيد الطلب #${id} ✅ نبحث لك عن سائق.`,
  alreadyConfirmed: (id) => `الطلب #${id} مؤكّد مسبقاً.`,
  tooLateToDecline: (id) => `الطلب #${id} مؤكّد مسبقاً. لتغييره، تحدث مع فريقنا.`,
  declined: (id) => `تم إلغاء الطلب #${id}. هل تحتاج إلى شيء آخر؟`,
  cancelled: (id) => `تم إلغاء الطلب #${id}. لديك سؤال؟ تحدث مع فريقنا.`,

  assigned: (id, rider) =>
    `الطلب #${id}: ${rider ? `سيوصله لك ${apart(rider)}` : "سيوصله لك أحد سائقينا"} 🛵 سنراسلك عند استلامه.`,
  pickedUp: (id) => `الطلب #${id} مع السائق وهو في الطريق 📦`,
  delivered: (id) => `تم توصيل الطلب #${id} ✅ شكراً لك!`,
  failed: (id) => `الطلب #${id}: نعتذر، لم نتمكن من توصيله. سيتواصل معك فريقنا بشأن الخطوة التالية.`,
  retry: (id, failedId, priceUsd) =>
    `سنحاول توصيل الطلب #${failedId} مرة أخرى. رقمه الجديد #${id}.\nرسم التوصيل: ${apart(`$${priceUsd}`)}`,
};

const FR_SIZES: Record<ParcelSize, string> = { S: "petit", M: "moyen", L: "grand" };
const fr: BotTexts = {
  sendPackage: "Envoyer un colis",
  buyBring: "Acheter et livrer",
  talkToUs: "Nous parler",
  confirm: "Confirmer",
  decline: "Non, merci",
  openForm: "Remplir la commande",

  menu: (name) => `Bonjour${name ? ` ${name}` : ""} 👋 Que pouvons-nous faire pour vous ?`,
  form: (service, hours) =>
    (service === "errand"
      ? "Dites-nous quoi acheter, où, et où le livrer."
      : "Dites-nous où récupérer votre colis et où le livrer.") +
    `\n\nLe lien fonctionne une seule fois, pendant ${hours} heures.`,
  human: "Bien sûr ! Quelqu'un de notre équipe va vous répondre ici.",
  media: "Bien reçu 👍 Quelqu'un de notre équipe va regarder et vous répondre ici.",

  quote: ({ orderId, service, size, from, to, priceUsd }) =>
    `Commande #${orderId}\n` +
    `${service === "errand" ? "Acheter et livrer" : size ? `Colis (${FR_SIZES[size]})` : "Colis"} : ` +
    `${from ?? "votre point de départ"} → ${to ?? "votre point d'arrivée"}\n` +
    `Frais de livraison : $${priceUsd}\n\n` +
    "Touchez Confirmer et nous vous trouvons un livreur.",
  priceChanged: "Le prix a changé.",
  priceLater: (id) => `Nous avons reçu votre commande #${id}. Notre équipe vous enverra bientôt le prix ici.`,

  confirmed: (id) => `La commande #${id} est confirmée ✅ Nous vous cherchons un livreur.`,
  alreadyConfirmed: (id) => `La commande #${id} est déjà confirmée.`,
  tooLateToDecline: (id) => `La commande #${id} est déjà confirmée. Pour la modifier, parlez à notre équipe.`,
  declined: (id) => `La commande #${id} est annulée. Besoin d'autre chose ?`,
  cancelled: (id) => `La commande #${id} a été annulée. Une question ? Parlez à notre équipe.`,

  assigned: (id, rider) =>
    `Commande #${id} : ${rider ?? "un livreur"} va vous livrer 🛵 Nous vous écrirons dès qu'elle est récupérée.`,
  pickedUp: (id) => `La commande #${id} est récupérée et en route 📦`,
  delivered: (id) => `La commande #${id} est livrée ✅ Merci !`,
  failed: (id) =>
    `Commande #${id} : désolés, nous n'avons pas pu la livrer. Notre équipe vous contactera pour la suite.`,
  retry: (id, failedId, priceUsd) =>
    `Nous réessayons la commande #${failedId}. Son nouveau numéro est #${id}.\nFrais de livraison : $${priceUsd}`,
};

const TEXTS: Record<Language, BotTexts> = { en, ar, fr };

// English until we know the client's language
export const textsFor = (language: Language | null | undefined): BotTexts => TEXTS[language ?? "en"];
