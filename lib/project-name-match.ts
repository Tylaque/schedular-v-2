// The delete window asks people to type the project name. Phones and pasted
// text can change quotes and spacing, so those differences are ignored.
function normalise(name: string): string {
  return name
    .normalize("NFKC")
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

export function projectNameMatches(typed: string, projectName: string): boolean {
  return normalise(typed) === normalise(projectName);
}
