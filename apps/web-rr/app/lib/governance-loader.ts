import { apiUrl } from "@no-wave/web-http";
import type { PublicTransparencyReport } from "@/lib/governance/governance-types.ts";
import { apiTimeoutMs, optionalApiBaseUrl } from "./runtime.ts";

export interface TransparencyLoaderResult {
  readonly report: PublicTransparencyReport | null;
  readonly unavailableReason: string | null;
}

/**
 * Fetches live zero-PII governance transparency data from the backend API.
 * Never falls back to fabricated demo numbers: if the API is unavailable,
 * returns `report: null` with a clear status reason.
 */
export async function loadPublicTransparencyReport(): Promise<TransparencyLoaderResult> {
  const baseUrl = optionalApiBaseUrl();
  if (!baseUrl) {
    return {
      report: null,
      unavailableReason: "API_BASE_URL is not configured for this environment.",
    };
  }

  let timeoutMs: number;
  try {
    timeoutMs = apiTimeoutMs();
  } catch {
    return {
      report: null,
      unavailableReason: "API_TIMEOUT_MS configuration is invalid.",
    };
  }

  try {
    const endpoint = apiUrl(baseUrl, "api/v1/governance/transparency");
    const response = await fetch(endpoint, {
      method: "GET",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      return {
        report: null,
        unavailableReason: `Upstream transparency endpoint returned HTTP ${response.status}.`,
      };
    }
    const payload: unknown = await response.json().catch(() => null);
    if (
      typeof payload !== "object" ||
      payload === null ||
      !("data" in payload) ||
      typeof (payload as { data: unknown }).data !== "object" ||
      (payload as { data: unknown }).data === null
    ) {
      return {
        report: null,
        unavailableReason: "Upstream transparency payload was malformed.",
      };
    }
    return {
      report: (payload as { data: PublicTransparencyReport }).data,
      unavailableReason: null,
    };
  } catch {
    return {
      report: null,
      unavailableReason: "Unable to reach the governance transparency service.",
    };
  }
}
