/**
 * Production access guard for the `/dev/components` Component Gallery (issue #361).
 *
 * Uses Vite's compile-time `import.meta.env?.DEV` flag (statically `false` in
 * production builds) so production deployments never expose the gallery and
 * always return a non-cacheable 404 without introducing new runtime env vars.
 */

export const DEV_GALLERY_HEADERS = {
  "cache-control": "no-store",
  "x-robots-tag": "noindex, nofollow",
} as const;

function defaultIsDev(): boolean {
  const metaEnv = (import.meta as { env?: { DEV?: boolean } }).env;
  return Boolean(metaEnv?.DEV);
}

export function isDevGalleryEnabled(isDev: boolean = defaultIsDev()): boolean {
  return isDev;
}

export function assertDevGalleryAccess(isDev: boolean = defaultIsDev()): void {
  if (!isDevGalleryEnabled(isDev)) {
    throw new Response("Not Found", {
      status: 404,
      headers: {
        "content-type": "text/plain; charset=utf-8",
        ...DEV_GALLERY_HEADERS,
      },
    });
  }
}
