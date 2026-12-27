// Rules for a project's logo initials: how long they may be, and how they are
// laid out inside the fixed-size badge. Shared by the form, the server
// actions and the badge so they always agree.

export const LOGO_INITIALS_MAX = 8;
export const LOGO_INITIALS_ERROR = `Logo initials can be up to ${LOGO_INITIALS_MAX} characters.`;

const MAX_PER_LINE = 4;

/**
 * Initials saved before the limit existed may be longer. They stay valid as
 * long as they are left unchanged, so an old project can always be saved.
 */
export function logoInitialsError(value: string, savedValue?: string): string | null {
  if (value.length <= LOGO_INITIALS_MAX || value === savedValue) return null;
  return LOGO_INITIALS_ERROR;
}

/** One line for up to 4 characters, otherwise two lines of up to 4. */
export function layoutLogoInitials(value: string): { lines: string[]; fontSize: number } {
  const chars = Array.from(value.trim()).slice(0, LOGO_INITIALS_MAX);
  const lines = chars.length <= MAX_PER_LINE ? [chars.join("")] : splitInTwo(chars);
  const longest = Math.max(...lines.map((line) => Array.from(line).length));
  return { lines, fontSize: longest <= 2 ? 16 : longest === 3 ? 14 : 12 };
}

function splitInTwo(chars: string[]): string[] {
  const middle = chars.length / 2;
  const atSpace = chars
    .map((char, i) => ({ char, i }))
    .filter(({ char }) => /\s/.test(char))
    .sort((a, b) => Math.abs(a.i - middle) - Math.abs(b.i - middle))
    .map(({ i }) => [chars.slice(0, i).join("").trim(), chars.slice(i + 1).join("").trim()])
    .find((parts) => parts.every((p) => p && Array.from(p).length <= MAX_PER_LINE));
  if (atSpace) return atSpace;

  const letters = chars.filter((char) => !/\s/.test(char));
  if (letters.length <= MAX_PER_LINE) return [letters.join("")];
  const half = Math.ceil(letters.length / 2);
  return [letters.slice(0, half).join(""), letters.slice(half).join("")];
}
