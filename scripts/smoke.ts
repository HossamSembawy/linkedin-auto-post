import { runSmoke } from "../src/smoke";

const url = process.argv[2] ?? process.env.BASE_URL;
if (!url) {
  console.error("Usage: npm run smoke -- https://your-app.onrender.com   (or export BASE_URL first)");
  process.exit(2);
}
console.log(`Checking ${url} ...\n(Render's free service sleeps when idle; the first request can take about a minute.)\n`);
const results = await runSmoke(url);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.name}: ${r.detail}`);
const failed = results.filter((r) => !r.ok).length;
console.log(failed === 0 ? "\nAll checks passed. Now open the site and sign in with LinkedIn once to finish." : `\n${failed} check(s) failed.`);
process.exit(failed === 0 ? 0 : 1);
