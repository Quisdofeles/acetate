// The rules for names a person types (projects and folders). The same rules
// as validateName in src/main/library-index.js, which has the final say; the
// page checks first so a project that isn't in the library yet, or a rename
// field, can explain a refused name without a round trip.

export const MAX_NAME_LENGTH = 200;

// -> the clean (trimmed) name, or throws with a readable message.
export function checkName(name, what = 'Name') {
  const trimmed = String(name ?? '').trim();
  if (trimmed === '') throw new Error(`${what} can't be empty.`);
  if (trimmed.length > MAX_NAME_LENGTH) throw new Error(`${what} can't be longer than ${MAX_NAME_LENGTH} characters.`);
  return trimmed;
}
