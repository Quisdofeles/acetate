// Random UUIDs: unique across documents too, so nodes pasted between files or
// merged later never collide, and an id is never handed out twice.
export function createId() {
  return globalThis.crypto.randomUUID();
}
