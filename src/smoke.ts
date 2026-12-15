export interface SmokeResult {
  name: string;
  ok: boolean;
  detail: string;
}

/**
 * Checks a deployed app from outside, using only what any visitor can do: no secrets needed.
 * It confirms the app is up and wired to its database, that the cron endpoint refuses a wrong
 * secret, that the dashboard is guarded, and that LinkedIn sign-in starts correctly.
 */
export async function runSmoke(baseUrl: string, options: { loginHost?: string; publicUrl?: string } = {}): Promise<SmokeResult[]> {
  const base = baseUrl.replace(/\/$/, "");
  /** The address the app believes it lives at (its BASE_URL); the same as `baseUrl` unless checking through another hostname. */
  const publicUrl = (options.publicUrl ?? baseUrl).replace(/\/$/, "");
  const loginHost = options.loginHost ?? "www.linkedin.com";
  const call = (path: string, init: RequestInit = {}) =>
    fetch(`${base}${path}`, { redirect: "manual", signal: AbortSignal.timeout(30_000), ...init });

  const check = async (name: string, run: () => Promise<string | Error>): Promise<SmokeResult> => {
    try {
      const outcome = await run();
      return outcome instanceof Error ? { name, ok: false, detail: outcome.message } : { name, ok: true, detail: outcome };
    } catch (err) {
      return { name, ok: false, detail: `the check failed: ${err instanceof Error ? err.message : String(err)} (is ${base} reachable?)` };
    }
  };

  return [
    await check("health", async () => {
      const res = await call("/health");
      const body: unknown = await res.json().catch(() => null);
      return res.status === 200 && (body as { status?: string } | null)?.status === "ok"
        ? "answered ok, so the app can reach its database"
        : new Error(`expected 200 {"status":"ok"}, got HTTP ${res.status}`);
    }),
    await check("tick rejects a wrong secret", async () => {
      const res = await call("/cron/tick", { method: "POST", headers: { "x-cron-secret": `not-the-secret-${Date.now()}` } });
      return res.status === 401 ? "answered 401" : new Error(`expected 401, got HTTP ${res.status}: anyone could trigger the jobs`);
    }),
    await check("dashboard needs sign-in", async () => {
      const res = await call("/dashboard");
      return res.status === 302 && res.headers.get("location") === "/login"
        ? "redirects to /login"
        : new Error(`expected a redirect to /login, got HTTP ${res.status}`);
    }),
    await check("LinkedIn login redirect", async () => {
      const res = await call("/auth/linkedin");
      const where = res.headers.get("location");
      if (res.status !== 302 || !where) return new Error(`expected a redirect to LinkedIn, got HTTP ${res.status}`);
      const url = new URL(where);
      if (url.hostname !== loginHost) return new Error(`redirects to ${url.hostname}, not ${loginHost}`);
      const redirectUri = url.searchParams.get("redirect_uri");
      if (redirectUri !== `${publicUrl}/auth/linkedin/callback`) {
        return new Error(`redirect_uri is ${redirectUri}; it must be ${publicUrl}/auth/linkedin/callback, exactly as set in the LinkedIn app`);
      }
      const cookieNotSecure = publicUrl.startsWith("https://") && !/;\s*secure/i.test(res.headers.get("set-cookie") ?? "");
      return cookieNotSecure ? new Error("the sign-in cookie is not marked Secure on an https site") : `redirects to LinkedIn with redirect_uri ${redirectUri}`;
    }),
  ];
}
