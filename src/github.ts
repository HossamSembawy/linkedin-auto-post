/** One commit of the owner's app: its message and when it was made. Never the code itself. */
export interface Commit {
  sha: string;
  message: string;
  committedAt: Date;
}

/** The commits could not be read. Kept apart from other errors so the owner is told exactly that. */
export class GithubError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GithubError";
  }
}

export interface GithubPort {
  /** Commits to the hs-dhikr repository made at or after `since`, newest first. Throws if they cannot be read. */
  recentCommits(since: Date): Promise<Commit[]>;
}

export interface GithubOptions {
  /** A read-only, fine-grained token for that one repository. */
  token: string;
  /** "owner/name" of the private hs-dhikr repository. */
  repo: string;
  /** Override for tests; defaults to the real API. */
  apiBaseUrl?: string;
}

/** Reads recent commits through the GitHub REST API. Only messages and dates are kept. */
export function createGithub(options: GithubOptions): GithubPort {
  const base = options.apiBaseUrl ?? "https://api.github.com";
  return {
    async recentCommits(since) {
      const url = `${base}/repos/${options.repo}/commits?${new URLSearchParams({ since: since.toISOString(), per_page: "100" })}`;
      let res: Response;
      try {
        res = await fetch(url, {
          headers: {
            authorization: `Bearer ${options.token}`,
            accept: "application/vnd.github+json",
            "x-github-api-version": "2022-11-28",
            "user-agent": "linkedin-auto-post",
          },
          signal: AbortSignal.timeout(15_000),
        });
      } catch {
        throw new Error("GitHub could not be reached");
      }
      if (!res.ok) throw new Error(`GitHub rejected the request for the commits (HTTP ${res.status})`);
      const body: unknown = await res.json().catch(() => null);
      if (!Array.isArray(body)) throw new Error("GitHub sent an unexpected answer for the commits");
      return body.flatMap((entry: { sha?: unknown; commit?: { message?: unknown; committer?: { date?: unknown } } }) => {
        const { sha, commit } = entry;
        const date = typeof commit?.committer?.date === "string" ? new Date(commit.committer.date) : null;
        if (typeof sha !== "string" || typeof commit?.message !== "string" || !date || Number.isNaN(date.getTime())) return [];
        return [{ sha, message: commit.message, committedAt: date }];
      });
    },
  };
}
