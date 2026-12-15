import { formatCairoSlot } from "./cairo-time";
import { splitPreview } from "./preview";
import type { QueueItem } from "./slots";

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function page(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; color: #1b1f23; background: #f3f2ef; }
  main { max-width: 40rem; margin: 0 auto; padding: 1rem; }
  .bar { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; padding: .75rem 1rem; background: #fff; border-bottom: 1px solid #d0d7de; }
  .slot { background: #fff; border: 1px solid #d0d7de; border-radius: .5rem; padding: 1rem; margin: 1rem 0; }
  .slot h2 { margin: 0 0 .25rem; font-size: 1.1rem; }
  .meta { margin: 0 0 .75rem; color: #57606a; font-size: .9rem; }
  .state { font-weight: 600; }
  .state-skipped, .state-failed, .state-missed { color: #b42318; }
  .reason { color: #b42318; margin: .5rem 0 0; }
  .preview { white-space: pre-wrap; margin: 0; line-height: 1.4; }
  .see-more { color: #0a66c2; font-weight: 600; }
  .preview-folded { opacity: .55; }
  .hint { color: #57606a; font-size: .8rem; margin: .5rem 0 0; }
  .button, button { display: inline-block; padding: .75rem 1.25rem; border: 0; border-radius: .5rem; background: #0a66c2; color: #fff; font-size: 1rem; text-decoration: none; cursor: pointer; }
</style>
</head>
<body>
${body}
</body>
</html>`;
}

export function loginPage(): string {
  return page(
    "Sign in",
    `<main><h1>LinkedIn auto-post</h1><p><a class="button" href="/auth/linkedin">Sign in with LinkedIn</a></p></main>`,
  );
}

function tokenStatus(daysLeft: number | null): string {
  if (daysLeft === null) return "Token: none stored. Log in again.";
  if (daysLeft === 0) return "Token expired. Log in again.";
  return `Token: ${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
}

const stateLabel = (state: string) => state.replace(/_/g, " ");

function slotCard(item: QueueItem): string {
  const kind = item.kind === "topic" ? "Topic post" : "hs.dhikr post (coming in a later release)";
  const topic = item.topic ? ` &middot; ${escapeHtml(item.topic)}` : "";
  let body = "";
  if (item.draftText) {
    const { visible, folded } = splitPreview(item.draftText);
    body =
      `<p class="preview"><span class="preview-visible">${escapeHtml(visible)}</span>` +
      (folded
        ? `<span class="see-more">&hellip;see more</span><span class="preview-folded">${escapeHtml(folded)}</span>`
        : "") +
      `</p><p class="hint">Preview is approximate: LinkedIn picks the exact cut-off by screen width.</p>`;
  }
  const reason = item.skipReason ? `<p class="reason">${escapeHtml(item.skipReason)}</p>` : "";
  return `<article class="slot" data-slot="${item.id}">
<h2>${escapeHtml(formatCairoSlot(item.scheduledAt))}</h2>
<p class="meta">${kind}${topic} &middot; <span class="state state-${item.state}">${escapeHtml(stateLabel(item.state))}</span></p>
${body}${reason}
</article>`;
}

export function dashboardPage(opts: {
  ownerName: string;
  tokenDaysLeft: number | null;
  queue: QueueItem[];
}): string {
  return page(
    "Dashboard",
    `<div class="bar" role="status"><span>${tokenStatus(opts.tokenDaysLeft)}</span></div>
<main>
<h1>Queue</h1>
<p>Signed in as ${escapeHtml(opts.ownerName)}. Times are Cairo time.</p>
${opts.queue.length ? opts.queue.map(slotCard).join("\n") : "<p>No slots yet. They appear after the first scheduler tick.</p>"}
<form method="post" action="/logout"><button type="submit">Log out</button></form>
</main>`,
  );
}
