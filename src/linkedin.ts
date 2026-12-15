/** What a successful "Sign in with LinkedIn" yields. */
export interface LinkedInLogin {
  /** OIDC `sub`: the member's stable ID. */
  memberId: string;
  name: string;
  accessToken: string;
  expiresInSeconds: number;
}

/** LinkedIn rejected the access token (401/403): publishing must stop until the owner logs in again. */
export class LinkedInTokenInvalidError extends Error {
  constructor(message = "LinkedIn rejected the access token") {
    super(message);
    this.name = "LinkedInTokenInvalidError";
  }
}

/** Any other failure talking to LinkedIn. */
export class LinkedInApiError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkedInApiError";
  }
}

export interface PostInput {
  accessToken: string;
  authorUrn: string;
  text: string;
  /** A PNG to attach, with the alt text screen readers announce. */
  image?: { png: Buffer; altText: string };
}

export interface LinkedInPort {
  authorizeUrl(state: string, redirectUri: string): string;
  exchangeCode(code: string, redirectUri: string): Promise<LinkedInLogin>;
  /** Publish a post, with its image if given (uploaded first). Throws LinkedInTokenInvalidError on 401/403, LinkedInApiError otherwise. */
  publishPost(input: PostInput): Promise<{ postId: string }>;
}

/** Where a published post can be viewed. */
export const linkedinPostUrl = (postId: string) => `https://www.linkedin.com/feed/update/${postId}/`;

/** Pinned LinkedIn API version (YYYYMM). Versions are supported for at least a year. */
export const LINKEDIN_VERSION = "202611";

/**
 * Escape text for the Posts API "little text format". Every reserved character takes a
 * backslash, except a `#` that starts a hashtag: plain "#word" is how LinkedIn wants hashtags.
 */
export function escapeLittleText(text: string): string {
  return text
    .replace(/[\\|{}@[\]()<>*_~]/g, "\\$&")
    .replace(/#/g, (hash, offset: number, whole: string) => {
      const before = whole[offset - 1] ?? "";
      const after = whole[offset + 1] ?? "";
      const startsHashtag = /[\p{L}\p{N}]/u.test(after) && !/[\p{L}\p{N}]/u.test(before);
      return startsHashtag ? hash : "\\#";
    });
}

export const LINKEDIN_SCOPES = "openid profile w_member_social";

/** Real adapter: LinkedIn's OIDC login and the Posts API. */
export function createLinkedIn(credentials: {
  clientId: string;
  clientSecret: string;
  /** Override for tests; defaults to LinkedIn's API host. */
  apiBaseUrl?: string;
}): LinkedInPort {
  const apiBaseUrl = credentials.apiBaseUrl ?? "https://api.linkedin.com";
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

    async publishPost({ accessToken, authorUrn, text, image }) {
      const headers = {
        authorization: `Bearer ${accessToken}`,
        "linkedin-version": LINKEDIN_VERSION,
        "x-restli-protocol-version": "2.0.0",
        "content-type": "application/json",
      };

      // Image first, so that no post exists unless the image did upload: never a text-only fallback.
      let imageUrn: string | undefined;
      if (image) imageUrn = await uploadImage({ apiBaseUrl, accessToken, headers, authorUrn, png: image.png });

      let res: Response;
      try {
        res = await fetch(`${apiBaseUrl}/rest/posts`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            author: authorUrn,
            commentary: escapeLittleText(text),
            visibility: "PUBLIC",
            distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
            ...(image ? { content: { media: { id: imageUrn!, altText: image.altText } } } : {}),
            lifecycleState: "PUBLISHED",
            isReshareDisabledByAuthor: false,
          }),
          signal: AbortSignal.timeout(30_000),
        });
      } catch (err) {
        // The request may have reached LinkedIn before the connection failed or timed out.
        throw new LinkedInApiError(
          `No clear answer from LinkedIn (${err instanceof Error ? err.message : String(err)}). ` +
            "The post may or may not be live: check LinkedIn before posting it by hand.",
        );
      }
      if (res.status === 401 || res.status === 403) throw new LinkedInTokenInvalidError();
      if (res.status !== 201) throw new LinkedInApiError(`LinkedIn post failed with status ${res.status}`);
      const postId = res.headers.get("x-restli-id");
      if (!postId) throw new LinkedInApiError("LinkedIn accepted the post but returned no post ID");
      return { postId };
    },
  };
}

/** Images API: initialize the upload, then PUT the bytes. Returns the image URN to attach to a post. */
async function uploadImage(opts: {
  apiBaseUrl: string;
  accessToken: string;
  headers: Record<string, string>;
  authorUrn: string;
  png: Buffer;
}): Promise<string> {
  const failed = (step: string, detail: string) => new LinkedInApiError(`LinkedIn image upload failed (${step}: ${detail}). No post was created.`);
  const call = async (step: string, run: () => Promise<Response>) => {
    let res: Response;
    try {
      res = await run();
    } catch (err) {
      throw failed(step, err instanceof Error ? err.message : String(err));
    }
    if (res.status === 401 || res.status === 403) throw new LinkedInTokenInvalidError();
    return res;
  };

  const init = await call("initialize", () =>
    fetch(`${opts.apiBaseUrl}/rest/images?action=initializeUpload`, {
      method: "POST",
      headers: opts.headers,
      body: JSON.stringify({ initializeUploadRequest: { owner: opts.authorUrn } }),
      signal: AbortSignal.timeout(30_000),
    }),
  );
  if (!init.ok) throw failed("initialize", `status ${init.status}`);
  const { value } = (await init.json().catch(() => ({}))) as { value?: { uploadUrl?: string; image?: string } };
  const uploadUrl = value?.uploadUrl;
  const imageUrn = value?.image;
  if (!uploadUrl || !imageUrn) throw failed("initialize", "no upload URL in the answer");

  const upload = await call("upload", () =>
    fetch(uploadUrl, {
      method: "PUT",
      headers: { authorization: `Bearer ${opts.accessToken}` },
      body: new Uint8Array(opts.png),
      signal: AbortSignal.timeout(60_000),
    }),
  );
  if (upload.status !== 200 && upload.status !== 201) throw failed("upload", `status ${upload.status}`);
  return imageUrn;
}
