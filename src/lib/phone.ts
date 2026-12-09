// Lebanon's country code. A number written without a country code is taken as Lebanese.
const LB = "961";

// Returns the number as digits only, country code first: "70 123 456" -> "96170123456".
// Returns null when it can't be a valid number.
export function normalizePhone(input: string): string | null {
  const raw = input.trim();
  const international = raw.startsWith("+") || raw.startsWith("00");
  // Remove spaces, dashes, brackets, dots and + so only the digits are left:
  //  "+961 (70) 123-456" -> "96170123456"
  let digits = raw.replace(/[\s\-().+]/g, "");
  //Anything other than digits still left (letters, other symbols) -> not a phone number
  if (!/^\d+$/.test(digits)) return null;
  // "00" is another way to write "+": 
  // "0096170123456" -> "96170123456"
  if (digits.startsWith("00")) digits = digits.slice(2);

  // Already has 961 (a full Lebanese number is at least 10 digits)
  const hasLbCode = digits.startsWith(LB) && digits.length >= 10;

  if (hasLbCode || !international) {
    let national = hasLbCode ? digits.slice(3) : digits;
    if (national.startsWith("0")) national = national.slice(1); // 03 123456 -> 3123456
    if (!/^\d{7,8}$/.test(national)) return null; // Lebanese numbers are 7 or 8 digits
    return LB + national;
  }

  // Another country, written with + or 00
  return /^\d{8,15}$/.test(digits) ? digits : null;
}