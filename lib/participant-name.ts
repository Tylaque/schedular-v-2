export const NAME_HAS_ADDRESS = "Please enter just your name, without web or email addresses.";

/**
 * Whether a name clearly contains a web or email address. Unclear ones, like
 * "St.John" or "site.com", are accepted so nobody's real name is refused;
 * unlinkedName stops those becoming links.
 */
export function nameHasAddress(name: string): boolean {
  const text = name.normalize("NFKC"); // full-width letters and symbols count too
  return /@|:\/\/|[^\s.]\.[a-z]{2,}\/\S/u.test(text) || /(^|[^\p{L}\p{N}])www\.\S/iu.test(text);
}

/** Whether a name and email address can be used for a booking at all. */
export function isValidParticipant(name: unknown, email: unknown): boolean {
  return typeof name === "string" && name.trim().length > 0 && name.length <= 200 && !/[<>]/.test(name) &&
    typeof email === "string" && email.length <= 254 &&
    /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email);
}

/**
 * A name as written in emails and invites. Mail apps turn "site.com" into a link
 * by themselves, so a space goes after any dot that could be part of an address:
 * "St.John" becomes "St. John". Initials like "J.R." stay as they are.
 */
export function unlinkedName(name: string): string {
  return name
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\ufeff]/g, " ")
    .replace(/\{(?=\{)/g, "{ ") // never read as a template field
    .replace(/:(?=\/\/)/g, ": ")
    .replace(/@(?=\S)/g, "@ ")
    // The other characters are treated as dots in web addresses.
    .replace(/([.\u2024\u3002\uff0e\uff61])(?=[^\s.]{2}|\d)/g, "$1 ");
}
