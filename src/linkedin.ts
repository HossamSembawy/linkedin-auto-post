/** What a successful "Sign in with LinkedIn" yields. */
export interface LinkedInLogin {
  /** OIDC `sub`: the member's stable ID. */
  memberId: string;
  name: string;
  accessToken: string;
  expiresInSeconds: number;
}

export interface LinkedInPort {
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<LinkedInLogin>;
}

export const LINKEDIN_SCOPES = "openid profile w_member_social";

/** Real adapter: LinkedIn's OIDC endpoints. Later tickets add the Posts API methods. */
export function createLinkedIn(credentials: { clientId: string; clientSecret: string }): LinkedInPort {
  return {
    authorizeUrl(state, redirectUri) {
      const params = new URLSearchParams({
        response_type: "code",
        client_id: credentials.clientId,
        redirect_uri: redirectUri,
        state,
        scope: LINKEDIN_SCOPES,
      });
      return `https://www.linkedin.com/oauth/v2/authorization?${params}`;
    },

    async exchangeCode(code, redirectUri) {
      const tokenRes = await fetch("https://www.linkedin.com/oauth/v2/accessToken", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          client_id: credentials.clientId,
          client_secret: credentials.clientSecret,
        }),
      });
      if (!tokenRes.ok) throw new Error(`LinkedIn token exchange failed: ${tokenRes.status}`);
      const token = (await tokenRes.json()) as { access_token: string; expires_in: number };

      const infoRes = await fetch("https://api.linkedin.com/v2/userinfo", {
        headers: { authorization: `Bearer ${token.access_token}` },
      });
      if (!infoRes.ok) throw new Error(`LinkedIn userinfo failed: ${infoRes.status}`);
      const info = (await infoRes.json()) as { sub: string; name?: string };

      return {
        memberId: info.sub,
        name: info.name ?? "LinkedIn member",
        accessToken: token.access_token,
        expiresInSeconds: token.expires_in,
      };
    },
  };
}
