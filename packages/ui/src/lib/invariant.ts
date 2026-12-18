/**
 * Asserts a condition that must hold by construction.
 * Throws an Error carrying the message when the condition is falsy.
 */
export function invariant(condition: unknown, message: string): asserts condition {
  if (!condition) {
    throw new Error(message);
  }
}
