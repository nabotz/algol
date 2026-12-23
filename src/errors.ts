/** Only for Algol's own shareable messages, never errors or text from outside Algol. */
export class AlgolError extends Error {}

export function shareableReason(error: unknown, fallback: string) {
  return error instanceof AlgolError ? error.message : fallback;
}
