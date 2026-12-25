import { useEffect, useRef, useState } from "react";
import { Link, useLoaderData } from "react-router";
import type { HeadersFunction, LoaderFunctionArgs, MetaFunction } from "react-router";
import { localeFor } from "../lib/locale.ts";
import { titleWithSite } from "../lib/meta.ts";
import { PRIVATE_PAGE_HEADERS } from "../lib/http-policy.ts";

type ConfirmPhase =
  | "ready"
  | "submitting"
  | "confirmed"
  | "expired"
  | "already_used"
  | "invalid"
  | "unavailable";

interface ConfirmLoaderData {
  readonly email: string;
  readonly token: string;
  readonly publicationId: string;
  readonly locale: "zh-CN" | "en";
}

/**
 * Public Double Opt-In confirmation landing page (`/newsletter/confirm` &
 * `/en/newsletter/confirm`).
 *
 * Security invariants:
 * - `GET` (`loader`) NEVER mutates subscription state — mail scanners and link
 *   prefetchers cannot accidentally consume the one-time token.
 * - On mount in the browser, the `token` query parameter is immediately scrubbed
 *   from the URL via `history.replaceState` and kept strictly in memory.
 * - Confirmation submits via `POST /api/newsletter/confirm` with `credentials: "omit"`
 *   (works without login or session cookies) and never persists the token to
 *   `localStorage`, `sessionStorage`, or console logs.
 */
export async function loader({ request }: LoaderFunctionArgs): Promise<ConfirmLoaderData> {
  const url = new URL(request.url);
  const email = url.searchParams.get("email")?.trim() ?? "";
  const token = url.searchParams.get("token")?.trim() ?? "";
  const publicationId = url.searchParams.get("publicationId")?.trim() ?? "";
  const locale = localeFor(url);
  return { email, token, publicationId, locale };
}

/** Private: the initial URL carries a single-use opt-in token. */
export const headers: HeadersFunction = () => PRIVATE_PAGE_HEADERS;

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => [
  {
    title: titleWithSite(
      loaderData?.locale === "en" ? "Confirm Newsletter Subscription" : "确认通讯订阅",
    ),
  },
  { name: "robots", content: "noindex, nofollow" },
];

export default function NewsletterConfirmRoute() {
  const { email, token, publicationId, locale } = useLoaderData<typeof loader>();
  const isEn = locale === "en";
  const tokenRef = useRef(token);

  const hasValidParams = email.length > 0 && token.length >= 16;
  const [phase, setPhase] = useState<ConfirmPhase>(hasValidParams ? "ready" : "invalid");
  const [detailMessage, setDetailMessage] = useState<string>("");

  useEffect(() => {
    if (typeof window === "undefined") return;
    const currentUrl = new URL(window.location.href);
    if (currentUrl.searchParams.has("token")) {
      currentUrl.searchParams.delete("token");
      const cleanPath =
        currentUrl.pathname +
        (currentUrl.searchParams.toString() ? `?${currentUrl.searchParams.toString()}` : "");
      window.history.replaceState(null, "", cleanPath);
    }
  }, []);

  async function handleConfirm() {
    const activeToken = tokenRef.current;
    if (!email || !activeToken || phase === "submitting") return;
    setPhase("submitting");
    setDetailMessage("");

    try {
      const response = await fetch("/api/newsletter/confirm", {
        method: "POST",
        credentials: "omit",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(
          publicationId
            ? { email, token: activeToken, publicationId }
            : { email, token: activeToken },
        ),
      });

      const body = (await response.json().catch(() => null)) as {
        data?: { status?: string; email?: string };
        error?: { code?: string; message?: string };
      } | null;

      if (response.ok) {
        tokenRef.current = "";
        setPhase("confirmed");
        return;
      }

      const code = body?.error?.code ?? "";
      if (response.status >= 500 || code === "API_UNAVAILABLE") {
        setPhase("unavailable");
        setDetailMessage(body?.error?.message ?? "");
        return;
      }
      if (code === "TOKEN_EXPIRED") {
        tokenRef.current = "";
        setPhase("expired");
        return;
      }
      if (code === "TOKEN_ALREADY_USED") {
        tokenRef.current = "";
        setPhase("already_used");
        return;
      }
      setPhase("invalid");
      setDetailMessage(body?.error?.message ?? "");
    } catch {
      setPhase("unavailable");
    }
  }

  const homeHref = isEn ? "/en" : "/";

  return (
    <main
      id="top"
      tabIndex={-1}
      className="nw-w nw-head nw-auth-page"
      data-route="newsletter-confirm"
      data-phase={phase}
    >
      <section className="nw-card" style={{ maxWidth: 560, margin: "4rem auto", padding: "2rem" }}>
        <p style={{ fontSize: "0.75rem", letterSpacing: "0.1em", textTransform: "uppercase", opacity: 0.65 }}>
          {isEn ? "No Wave · Newsletter" : "无浪潮 · 邮件通讯"}
        </p>

        {phase === "ready" || phase === "submitting" ? (
          <>
            <h1 style={{ marginTop: "0.5rem" }}>
              {isEn ? "Confirm your subscription" : "确认您的通讯订阅"}
            </h1>
            <p style={{ marginTop: "1rem", lineHeight: 1.7 }}>
              {isEn
                ? `Click the button below to activate newsletter delivery for ${email}.`
                : `点击下方按钮即可激活 ${email} 的邮件通讯订阅。`}
            </p>
            <div style={{ marginTop: "1.5rem", display: "flex", gap: "0.75rem", alignItems: "center" }}>
              <button
                type="button"
                data-testid="newsletter-confirm-submit"
                disabled={phase === "submitting"}
                onClick={() => { void handleConfirm(); }}
                className="nw-btn nw-btn-primary"
              >
                {phase === "submitting"
                  ? isEn
                    ? "Confirming..."
                    : "正在确认..."
                  : isEn
                    ? "Confirm Subscription"
                    : "确认订阅"}
              </button>
            </div>
          </>
        ) : null}

        {phase === "confirmed" ? (
          <div data-testid="newsletter-confirm-success">
            <h1 style={{ marginTop: "0.5rem" }}>
              {isEn ? "Subscription confirmed" : "订阅已确认"}
            </h1>
            <p style={{ marginTop: "1rem", lineHeight: 1.7 }}>
              {isEn
                ? `${email} is now active. You will receive future issues directly in your inbox.`
                : `${email} 已成功激活订阅。您将在收件箱中收到后续刊期。`}
            </p>
            <p style={{ marginTop: "1.5rem" }}>
              <Link to={homeHref}>{isEn ? "Return to No Wave" : "返回无浪潮首页"}</Link>
            </p>
          </div>
        ) : null}

        {phase === "already_used" ? (
          <div data-testid="newsletter-confirm-already-used">
            <h1 style={{ marginTop: "0.5rem" }}>
              {isEn ? "Link already used" : "确认链接已使用"}
            </h1>
            <p style={{ marginTop: "1rem", lineHeight: 1.7 }}>
              {isEn
                ? "This one-time confirmation link has already been used. Your subscription is already active or has been updated."
                : "此一次性确认链接已被使用过，无需重复确认。"}
            </p>
            <p style={{ marginTop: "1.5rem" }}>
              <Link to={homeHref}>{isEn ? "Return to No Wave" : "返回无浪潮首页"}</Link>
            </p>
          </div>
        ) : null}

        {phase === "expired" ? (
          <div data-testid="newsletter-confirm-expired">
            <h1 style={{ marginTop: "0.5rem" }}>
              {isEn ? "Confirmation link expired" : "确认链接已过期"}
            </h1>
            <p style={{ marginTop: "1rem", lineHeight: 1.7 }}>
              {isEn
                ? "This confirmation link has expired. Please submit your email again to request a fresh confirmation link."
                : "该确认链接已超过有效期，请重新提交您的邮箱以获取新的确认链接。"}
            </p>
            <p style={{ marginTop: "1.5rem" }}>
              <Link to={homeHref}>{isEn ? "Return to No Wave" : "返回无浪潮首页"}</Link>
            </p>
          </div>
        ) : null}

        {phase === "invalid" ? (
          <div data-testid="newsletter-confirm-invalid">
            <h1 style={{ marginTop: "0.5rem" }}>
              {isEn ? "Invalid confirmation link" : "无效的确认链接"}
            </h1>
            <p style={{ marginTop: "1rem", lineHeight: 1.7 }}>
              {isEn
                ? "The confirmation link is missing required parameters or is no longer valid."
                : "确认链接缺少必要参数或已失效，请检查邮件中的完整链接。"}
            </p>
            {detailMessage ? (
              <p style={{ marginTop: "0.5rem", fontSize: "0.875rem", opacity: 0.7 }}>
                {detailMessage}
              </p>
            ) : null}
            <p style={{ marginTop: "1.5rem" }}>
              <Link to={homeHref}>{isEn ? "Return to No Wave" : "返回无浪潮首页"}</Link>
            </p>
          </div>
        ) : null}

        {phase === "unavailable" ? (
          <div data-testid="newsletter-confirm-unavailable">
            <h1 style={{ marginTop: "0.5rem" }}>
              {isEn ? "Service temporarily unavailable" : "服务暂时不可用"}
            </h1>
            <p style={{ marginTop: "1rem", lineHeight: 1.7 }}>
              {isEn
                ? "We could not reach the confirmation service right now. Please try again in a moment."
                : "暂时无法连接确认服务，请稍后重试。"}
            </p>
            <div style={{ marginTop: "1.5rem" }}>
              <button
                type="button"
                onClick={() => { void handleConfirm(); }}
                className="nw-btn nw-btn-primary"
              >
                {isEn ? "Try Again" : "重试"}
              </button>
            </div>
          </div>
        ) : null}
      </section>
    </main>
  );
}
