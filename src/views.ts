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

export function dashboardPage(opts: { ownerName: string; tokenDaysLeft: number | null }): string {
  return page(
    "Dashboard",
    `<div class="bar" role="status"><span>${tokenStatus(opts.tokenDaysLeft)}</span></div>
<main>
<h1>Dashboard</h1>
<p>Signed in as ${escapeHtml(opts.ownerName)}.</p>
<form method="post" action="/logout"><button type="submit">Log out</button></form>
</main>`,
  );
}
