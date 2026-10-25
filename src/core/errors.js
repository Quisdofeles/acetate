// One error type for every rejected operation, so callers (and later the UI)
// can tell a model rule violation apart from a genuine bug.
export class ModelError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ModelError';
  }
}
