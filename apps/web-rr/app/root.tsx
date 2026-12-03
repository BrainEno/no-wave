import type { ReactNode } from "react";
import {
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
  isRouteErrorResponse,
  useLocation,
  useRouteError,
} from "react-router";
import type { HeadersFunction, LinksFunction } from "react-router";
import { PRIVATE_PAGE_HEADERS } from "./lib/http-policy.ts";
import { titleWithSite } from "./lib/meta.ts";
import { siteUrl } from "./lib/runtime.ts";
/**
 * The site shell — top navigation, language switch, notification panel, the
 * smooth-scroll wrapper and the footer — is the shared client component
 * `SiteChrome` from `@no-wave/web-ui`. It is the same shell every page is
 * rendered into, including 404s, so a dead link still arrives with a way out.
 *
 * It is a client component, so `apps/web-rr/test/client-bundle.test.ts` asserts
 * it is actually in the emitted client assets: markup that never hydrates is
 * invisible to every HTTP assertion.
 */
import { SiteChrome } from "@/components/chrome/site-chrome.tsx";
// The shared stylesheet, emitted as a hashed asset by Vite rather than copied.
import wordmarkSans from "../../../packages/web-ui/src/styles/fonts/inter-tight-normal-400-700-common.woff2?url";
import wordmarkItalic from "../../../packages/web-ui/src/styles/fonts/instrument-serif-italic-italic-400-common.woff2?url";
import fontStyles from "../../../packages/web-ui/src/styles/fonts.css?url";
import globalStyles from "../../../packages/web-ui/src/styles/globals.css?url";

export const links: LinksFunction = () => [
  // Declared explicitly so the browser fetches the icon we ship instead of
  // probing /favicon.ico on its own. React Router routes every path through the
  // router, so an undeclared icon used to arrive as a real request for
  // "/favicon.ico" and blow up as `No route matches URL "/favicon.ico"` on
  // every page load. Both files exist in public/ as well, because some clients
  // still ask for /favicon.ico regardless of what is declared here.
  { rel: "icon", href: "/favicon.ico", sizes: "any" },
  { rel: "icon", type: "image/png", href: "/favicon.png", sizes: "256x256" },
  // Both are used in the shared wordmark; no CJK/full-family preload fan-out.
  { rel: "preload", as: "font", type: "font/woff2", crossOrigin: "anonymous", href: wordmarkSans },
  { rel: "preload", as: "font", type: "font/woff2", crossOrigin: "anonymous", href: wordmarkItalic },
  // Same-origin Unicode subsets, hashed and cached with the rest of the build.
  { rel: "stylesheet", href: fontStyles },
  { rel: "stylesheet", href: globalStyles },
];

/**
 * Publish the site origin to every route's `meta`.
 *
 * `meta` does not only run on the server: React Router's `<Meta />` calls the
 * route module's `meta` again in the browser — on hydration and on every
 * client-side navigation — so anything `meta` reads has to survive there.
 * `process.env` does not, which is why reading `SITE_URL` inside `meta`
 * threw `ReferenceError: process is not defined` in development. The
 * production build hid the same mistake instead of surfacing it: Vite replaces
 * an unresolvable `process.env` with `{}` in browser bundles, so the client
 * silently produced `https://example.invalid` canonical and Open Graph URLs
 * while the server-rendered HTML stayed correct.
 *
 * The root loader is the one place that genuinely runs on the server, so it
 * reads the environment once per request and hands the value down. Route
 * `meta` reads it back with `siteUrlFromMatches()`. The value is still read per
 * request, never at build time, so changing `SITE_URL` needs a restart and not
 * a rebuild — which is what the "no `define` for `process.env.*`" note in
 * `vite.config.ts` exists to protect.
 */
export function loader() {
  return { siteUrl: siteUrl() };
}

function Document({
  children,
  lang = "zh-CN",
  title,
  robots,
}: {
  children: ReactNode;
  lang?: string;
  title?: string;
  robots?: string;
}) {
  return (
    <html lang={lang}>
      <head>
        <meta charSet="utf-8" />
        <meta name="color-scheme" content="light dark" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        {title ? <title>{title}</title> : null}
        {robots ? <meta name="robots" content={robots} /> : null}
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App() {
  const { pathname } = useLocation();
  return (
    <Document lang={pathname === "/en" || pathname.startsWith("/en/") ? "en" : "zh-CN"}>
      <SiteChrome>
        <Outlet />
      </SiteChrome>
    </Document>
  );
}

/**
 * Error boundary for both hard 404s (thrown from loaders as `data(..., 404)`)
 * and unexpected failures. The status code is preserved: a missing article must
 * answer 404, never a soft 404 with a 200 status.
 *
 * The response is also private and titled: a crawler that follows a dead link
 * has to see a 404 *and* a page that says so, while route-level `meta` is not
 * applied to error responses, so both are set here.
 */
export const headers: HeadersFunction = ({ errorHeaders }) =>
  errorHeaders ? { ...PRIVATE_PAGE_HEADERS } : {};

export function ErrorBoundary() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;

  return (
    // A dead link has to arrive with the same navigation as any other page —
    // otherwise the one page a visitor most needs a way out of has none.
    <Document lang="zh-CN" title={titleWithSite(notFound ? "404" : "服务暂时不可用")} robots="noindex, nofollow">
      <SiteChrome>
        <main id="top" tabIndex={-1} className="nw-w nw-head nw-error-page" data-error-boundary={notFound ? "404" : "500"}>
          <h1 data-reveal>{notFound ? "这一页不存在" : "服务暂时不可用"}</h1>
          <p className="nw-ep">
            {notFound
              ? "链接可能已失效，或作品尚未发布。"
              : "内容暂时无法加载，请稍后重试。"}
          </p>
          <p>
            <a className="nw-btn" href="/">返回首页</a>
          </p>
        </main>
      </SiteChrome>
    </Document>
  );
}
