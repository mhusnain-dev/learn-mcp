import { AsyncLocalStorage } from "node:async_hooks";

/**
 * AsyncLocalStorage to store the current request during the request lifecycle.
 * This allows tool callbacks to access the HTTP request (for headers, cookies, etc.)
 * even though the SDK's ServerContext doesn't expose it directly.
 */
const requestStorage = new AsyncLocalStorage<Request>();

/**
 * Runs the given function with the request stored in the AsyncLocalStorage.
 * Call this once at the beginning of the request (in the factory function).
 */
export function runWithRequest<T>(request: Request, fn: () => T): T {
  return requestStorage.run(request, fn);
}

/**
 * Gets the current HTTP request, if available.
 * Returns undefined outside of a request context (e.g., during build, tests without request).
 */
export function getRequest(): Request | undefined {
  return requestStorage.getStore();
}

/**
 * Gets the current HTTP request, throwing if not available.
 * Use in tool callbacks that require the request (e.g., for auth).
 */
export function requireRequest(): Request {
  const request = requestStorage.getStore();
  if (!request) {
    throw new Error("No request context available. This should only be called during a request.");
  }
  return request;
}
