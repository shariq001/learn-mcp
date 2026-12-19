import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";
import { validateClientIdUrl } from "@better-auth/cimd";

export type FetchLike = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Create a Workers-safe CIMD metadata resource fetcher.
 *
 * Refuses HTTP redirects (301, 302, 303, 307, 308) and private/reserved URLs
 * to prevent SSRF, while letting 304 Not Modified responses pass through so
 * Better Auth's CIMD plugin can revalidate cached documents via If-None-Match.
 */
export function createCimdFetcher(
  fetchImpl: FetchLike = globalThis.fetch,
): ClientMetadataResourceFetch {
  return async (input, init) => {
    const request = new Request(input, init);
    const urlError = validateClientIdUrl(request.url);
    if (urlError) {
      throw new TypeError(urlError);
    }

    if (request.method !== "GET" && request.method !== "HEAD") {
      throw new TypeError("CIMD metadata fetch supports only GET and HEAD");
    }

    const response = await fetchImpl(request, {
      ...init,
      redirect: "manual",
    });

    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.status >= 300 &&
        response.status < 400 &&
        response.status !== 304)
    ) {
      await response.body?.cancel().catch(() => {});
      throw new TypeError(
        `CIMD metadata fetch refused redirect (HTTP ${response.status})`,
      );
    }

    // 304 Not Modified must reach @better-auth/cimd intact for ETag revalidation.
    return response;
  };
}

export const fetchClientMetadataResource = createCimdFetcher();
