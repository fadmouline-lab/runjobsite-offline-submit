/**
 * Wraps a promise with a timeout. Rejects with an Error if the promise does not
 * resolve or reject within ms. The underlying operation may still run until
 * completion or platform timeout; the caller will not wait indefinitely.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  message?: string
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(message ?? 'Request timed out')),
        ms
      )
    ),
  ]);
}
