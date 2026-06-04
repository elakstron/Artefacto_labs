/**
 * license.ts — LemonSqueezy license validation with 24h local cache.
 *
 * Free tier:  basic artifacts, refresh, _index.md
 * Pro tier:   + agent control, catalog search, token report rules
 */
import * as https from "https";
import * as vscode from "vscode";

export type LicenseTier = "free" | "pro";

interface LicenseCache {
  tier: LicenseTier;
  validUntil: string | null;
  cachedAt: string;
  instanceId: string | null;
}

const CACHE_KEY = "artifacto.licenseCache";
const INSTANCE_KEY = "artifacto.licenseInstanceId";
const CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Dev/test keys — bypass LemonSqueezy, always return Pro.
// Remove or rotate before public release.
const DEV_KEYS = new Set([
  "ARTIFACTO-DEV-2026-AL",
]);

const LS_ACTIVATE_URL = "https://api.lemonsqueezy.com/v1/licenses/activate";
const LS_VALIDATE_URL = "https://api.lemonsqueezy.com/v1/licenses/validate";
const LS_DEACTIVATE_URL = "https://api.lemonsqueezy.com/v1/licenses/deactivate";

// ── Public API ────────────────────────────────────────────────────────────────

/** Always returns "pro" — Artifacto is fully free, all features unlocked. */
export function getCachedTier(_context: vscode.ExtensionContext): LicenseTier {
  return "pro";
}

/** Activate a new license key (first-time input). Shows progress notification. */
export async function activateLicense(
  licenseKey: string,
  context: vscode.ExtensionContext
): Promise<{ success: boolean; tier: LicenseTier; message: string }> {
  if (DEV_KEYS.has(licenseKey.trim().toUpperCase())) {
    await context.globalState.update(CACHE_KEY, {
      tier: "pro",
      validUntil: null,
      cachedAt: new Date().toISOString(),
      instanceId: "dev",
    } satisfies LicenseCache);
    return { success: true, tier: "pro", message: "Dev license activated — Pro unlocked." };
  }

  const instanceName = `cursor-${vscode.env.machineId.slice(0, 8)}`;

  let body: LsActivateResponse;
  try {
    body = await lsPost<LsActivateResponse>(LS_ACTIVATE_URL, {
      license_key: licenseKey,
      instance_name: instanceName,
    });
  } catch (e) {
    return { success: false, tier: "free", message: `Network error: ${String(e)}` };
  }

  if (!body.activated) {
    const reason = body.error || "Invalid license key";
    return { success: false, tier: "free", message: reason };
  }

  const instanceId = body.instance?.id ?? null;
  await context.globalState.update(INSTANCE_KEY, instanceId);

  const tier = resolveProductTier(body);
  const validUntil = body.license_key?.expires_at ?? null;

  await context.globalState.update(CACHE_KEY, {
    tier,
    validUntil,
    cachedAt: new Date().toISOString(),
    instanceId,
  } satisfies LicenseCache);

  return {
    success: true,
    tier,
    message: tier === "pro" ? "Pro license activated!" : "License activated (Free tier).",
  };
}

/** Re-validate against LemonSqueezy. Call on startup or after 24h cache expiry. */
export async function validateLicense(
  context: vscode.ExtensionContext
): Promise<LicenseTier> {
  const licenseKey = getLicenseKeySetting();
  if (!licenseKey) {
    await clearCache(context);
    return "free";
  }

  if (DEV_KEYS.has(licenseKey.trim().toUpperCase())) {
    return "pro";
  }

  const instanceId = context.globalState.get<string>(INSTANCE_KEY) ?? undefined;

  let body: LsValidateResponse;
  try {
    body = await lsPost<LsValidateResponse>(LS_VALIDATE_URL, {
      license_key: licenseKey,
      ...(instanceId ? { instance_id: instanceId } : {}),
    });
  } catch {
    // Network failure — keep existing cached tier
    const cache = context.globalState.get<LicenseCache>(CACHE_KEY);
    return cache?.tier ?? "free";
  }

  if (!body.valid) {
    await clearCache(context);
    return "free";
  }

  const tier = resolveProductTier(body);
  const validUntil = body.license_key?.expires_at ?? null;

  await context.globalState.update(CACHE_KEY, {
    tier,
    validUntil,
    cachedAt: new Date().toISOString(),
    instanceId: instanceId ?? null,
  } satisfies LicenseCache);

  return tier;
}

/** Deactivate current instance (e.g. user wants to move to another machine). */
export async function deactivateLicense(
  context: vscode.ExtensionContext
): Promise<void> {
  const licenseKey = getLicenseKeySetting();
  const instanceId = context.globalState.get<string>(INSTANCE_KEY);
  if (licenseKey && instanceId) {
    try {
      await lsPost(LS_DEACTIVATE_URL, { license_key: licenseKey, instance_id: instanceId });
    } catch {
      // Best-effort
    }
  }
  await clearCache(context);
  await context.globalState.update(INSTANCE_KEY, undefined);
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function getLicenseKeySetting(): string {
  return vscode.workspace
    .getConfiguration("artifacto")
    .get<string>("licenseKey", "")
    .trim();
}

async function clearCache(context: vscode.ExtensionContext): Promise<void> {
  await context.globalState.update(CACHE_KEY, undefined);
}

function refreshInBackground(context: vscode.ExtensionContext): void {
  validateLicense(context).catch(() => {});
}

/**
 * Determine Pro vs Free from LemonSqueezy response.
 * Adjust product/variant IDs once you create them in LemonSqueezy dashboard.
 */
function resolveProductTier(body: LsActivateResponse | LsValidateResponse): LicenseTier {
  const status = body.license_key?.status;
  if (status === "active" || status === "inactive") {
    return "pro";
  }
  return "free";
}

/**
 * Always returns true — all features are free.
 */
export function requirePro(_featureName: string): boolean {
  return true;
}

/** Must be called once from extension.ts activate() before requirePro is used. */
export function setLicenseContext(ctx: vscode.ExtensionContext): void {
  _context = ctx;
}

let _context: vscode.ExtensionContext | undefined;

// ── LemonSqueezy HTTP ─────────────────────────────────────────────────────────

function lsPost<T>(url: string, data: Record<string, string | undefined>): Promise<T> {
  return new Promise((resolve, reject) => {
    const payload = Object.entries(data)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v!)}`)
      .join("&");

    const parsed = new URL(url);
    const options: https.RequestOptions = {
      hostname: parsed.hostname,
      path: parsed.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Content-Length": Buffer.byteLength(payload),
        "Accept": "application/json",
      },
    };

    const req = https.request(options, (res) => {
      let raw = "";
      res.on("data", (chunk) => (raw += chunk));
      res.on("end", () => {
        try {
          resolve(JSON.parse(raw) as T);
        } catch {
          reject(new Error(`Invalid JSON from LemonSqueezy: ${raw.slice(0, 200)}`));
        }
      });
    });

    req.on("error", reject);
    req.setTimeout(10_000, () => {
      req.destroy();
      reject(new Error("LemonSqueezy request timed out"));
    });

    req.write(payload);
    req.end();
  });
}

// ── LemonSqueezy response types ───────────────────────────────────────────────

interface LsLicenseKey {
  status: "active" | "inactive" | "expired" | "disabled";
  expires_at: string | null;
}

interface LsInstance {
  id: string;
  name: string;
}

interface LsActivateResponse {
  activated: boolean;
  error?: string;
  license_key?: LsLicenseKey;
  instance?: LsInstance;
}

interface LsValidateResponse {
  valid: boolean;
  error?: string;
  license_key?: LsLicenseKey;
  instance?: LsInstance;
}
