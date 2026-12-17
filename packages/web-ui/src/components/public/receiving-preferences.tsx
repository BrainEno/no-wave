import { useCallback, useEffect, useState } from "react";
import type { Locale } from "@/lib/content.ts";
import { getUi } from "@/lib/ui-copy.ts";
import type { MessagingActor } from "@/components/public/messaging-controls.tsx";

/**
 * 接收偏好 — what may reach this account (ADR 0070 §3).
 *
 * Three modes, and the one that matters is the one that is *not* `all`:
 *
 *   - `all` — every message is delivered;
 *   - `following_only` — only the messages of the people this account follows;
 *   - `none` — nothing is delivered.
 *
 * Two things this control deliberately does **not** do.
 *
 * It does not decide anything itself: the server decides, at the moment a
 * message is written, and writes the decision down. Changing the preference
 * afterwards therefore does not deliver what was suppressed earlier, and the
 * copy says so — a control that promised a backfill would be promising
 * something the system does not do.
 *
 * And it does not name the account. The preference belongs to whoever the
 * cookie belongs to; the browser only says which mode it wants.
 */
type Mode = "all" | "following_only" | "none";

const MODES: readonly Mode[] = ["all", "following_only", "none"];

function isMode(value: unknown): value is Mode {
  return typeof value === "string" && (MODES as readonly string[]).includes(value);
}

export function ReceivingPreferences({ locale, actor }: { locale: Locale; actor: MessagingActor }) {
  const ui = getUi(locale).messages;
  const [mode, setMode] = useState<Mode | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"load" | "save" | null>(null);
  const [saved, setSaved] = useState(false);
  const privacy = actor.privacy;

  const load = useCallback(async () => {
    const lease = privacy.beginRead();
    if (!lease) return;
    const epoch = lease.epoch;
    try {
      const response = await fetch("/api/authoring/message-preferences", {
        headers: lease.headers,
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        signal: lease.signal,
      });
      if (!privacy.accepts(epoch)) return;
      if (!response.ok) { setProblem("load"); return; }
      const payload: unknown = await response.json().catch(() => null);
      const read = readMode(payload);
      if (read === null) { setProblem("load"); return; }
      setMode(read);
    } catch {
      if (privacy.accepts(epoch)) setProblem("load");
    } finally {
      lease.finish();
    }
  }, [privacy]);

  useEffect(() => {
    if (actor.readable) void load();
  }, [actor.readable, load]);

  const save = useCallback(async (next: Mode) => {
    const lease = privacy.beginRead();
    if (!lease) return;
    const epoch = lease.epoch;
    setBusy(true);
    setProblem(null);
    setSaved(false);
    try {
      const response = await fetch("/api/authoring/message-preferences", {
        method: "PUT",
        headers: { ...lease.headers, "content-type": "application/json", accept: "application/json" },
        credentials: "same-origin",
        cache: "no-store",
        redirect: "error",
        body: JSON.stringify({ mode: next }),
        signal: lease.signal,
      });
      if (!privacy.accepts(epoch)) return;
      if (!response.ok) { setProblem("save"); return; }
      const payload: unknown = await response.json().catch(() => null);
      const read = readMode(payload);
      if (read === null) { setProblem("save"); return; }
      setMode(read);
      setSaved(true);
    } catch {
      if (privacy.accepts(epoch)) setProblem("save");
    } finally {
      if (privacy.accepts(epoch)) setBusy(false);
      lease.finish();
    }
  }, [privacy]);

  return (
    <section className="nw-m nw-thread-preferences" aria-label={ui.preferencesTitle}>
      <h2 className="nw-m">{ui.preferencesTitle}</h2>
      <p className="nw-m nw-thread-note">{ui.preferencesHint}</p>
      <label className="nw-m nw-compose-label" htmlFor="nw-receiving-mode">{ui.preferencesTitle}</label>
      <select
        id="nw-receiving-mode"
        className="nw-compose-box"
        value={mode ?? ""}
        disabled={busy || mode === null}
        onChange={(event) => {
          const next = event.target.value;
          if (!isMode(next)) return;
          setMode(next);
          void save(next);
        }}
      >
        {mode === null ? <option value="" /> : null}
        <option value="all">{ui.preferencesAll}</option>
        <option value="following_only">{ui.preferencesFollowingOnly}</option>
        <option value="none">{ui.preferencesNone}</option>
      </select>
      {problem === "load" ? <p className="nw-m nw-compose-error" role="alert">{ui.preferencesLoadFailed}</p> : null}
      {problem === "save" ? <p className="nw-m nw-compose-error" role="alert">{ui.preferencesFailed}</p> : null}
      {saved && problem === null ? <p className="nw-m nw-thread-note" role="status">{ui.preferencesSaved}</p> : null}
    </section>
  );
}

/**
 * The mode of a preference answer.
 *
 * `null` means "the answer was not a preference" — a failure here, not a
 * default. The default is `all`, and it is the server that knows it: a client
 * that assumed `all` would quietly widen what reaches the account.
 */
function readMode(payload: unknown): Mode | null {
  if (typeof payload !== "object" || payload === null) return null;
  const data = (payload as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const mode = (data as { mode?: unknown }).mode;
  return isMode(mode) ? mode : null;
}
