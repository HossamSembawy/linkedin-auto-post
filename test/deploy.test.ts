import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(path, "utf8");
const envVars = read(".env.example")
  .split("\n")
  .flatMap((line) => line.match(/^([A-Z][A-Z0-9_]*)=/)?.[1] ?? []);

describe("deployment files", () => {
  it("lists every variable of .env.example, so the other checks below cover them all", () => {
    expect(envVars).toContain("DATABASE_URL");
    expect(envVars).toContain("HS_DHIKR_REPO");
    expect(envVars.length).toBeGreaterThanOrEqual(13);
  });

  it("the Render blueprint is a free web service with a health check, and asks for every variable without storing a value", () => {
    const yaml = read("render.yaml");
    expect(yaml).toMatch(/plan: free/);
    expect(yaml).toMatch(/healthCheckPath: \/health/);
    expect(yaml).toMatch(/startCommand: npm start/);
    for (const name of envVars.filter((v) => v !== "PORT")) {
      expect(yaml, name).toMatch(new RegExp(`key: ${name}\\n\\s+sync: false`));
    }
  });

  it("the setup wizard is valid bash and walks through every variable", () => {
    execFileSync("bash", ["-n", "scripts/setup-wizard.sh"]);
    const wizard = read("scripts/setup-wizard.sh");
    for (const name of envVars.filter((v) => v !== "PORT")) expect(wizard, name).toContain(name);
  });

  it("the setup wizard covers every external service and never asks for a payment", () => {
    const wizard = read("scripts/setup-wizard.sh");
    for (const service of ["Neon", "Render", "LinkedIn", "Telegram", "cron-job.org", "GitHub", "Anthropic"]) {
      expect(wizard, service).toContain(service);
    }
    expect(wizard).toMatch(/never asks you to pay/i);
    expect(wizard).toMatch(/skip.*card/i);
    expect(wizard).toMatch(/add (the )?credit yourself/i);
    expect(wizard).not.toMatch(/enter (your )?(credit )?card (number|details)/i);
  });

  it("the README covers the problem, the architecture diagram, the approve-then-post rationale, the stack and the tests", () => {
    const readme = read("README.md");
    expect(readme).toMatch(/## The problem/);
    expect(readme).toMatch(/```mermaid\nflowchart/);
    expect(readme).toMatch(/API Terms of Use/);
    expect(readme).toMatch(/## Why every post is approved by hand/);
    expect(readme).toMatch(/## Stack/);
    expect(readme).toMatch(/npm test/);
    expect(readme).toMatch(/npm run demo/);
  });

  it("no tracked file contains a secret", () => {
    const files = execFileSync("git", ["ls-files", "-z"]).toString().split("\0").filter((f) => f && !f.startsWith("drizzle/meta") && f !== "package-lock.json");
    const patterns = [/sk-ant-[A-Za-z0-9_-]{20,}/, /ghp_[A-Za-z0-9]{30,}/, /github_pat_[A-Za-z0-9_]{30,}/, /\b\d{8,}:[A-Za-z0-9_-]{30,}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];
    for (const file of files) {
      if (file === "test/deploy.test.ts") continue;
      let text: string;
      try {
        text = read(file);
      } catch {
        continue; // deleted in the working tree
      }
      for (const pattern of patterns) expect(text, `${file} matches ${pattern}`).not.toMatch(pattern);
    }
    expect(execFileSync("git", ["ls-files", ".env"]).toString().trim()).toBe("");
  });
});
