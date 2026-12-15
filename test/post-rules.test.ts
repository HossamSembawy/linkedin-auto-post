import { describe, expect, it } from "vitest";
import { checkPostRules, INSTAGRAM_URL } from "../src/post-rules";
import { validPost } from "./helpers/harness";

const words = (n: number) => "word ".repeat(n).trim();

describe("checkPostRules", () => {
  it("passes a post of 80 to 150 words with exactly three hashtags", () => {
    expect(checkPostRules(validPost())).toEqual([]);
    expect(checkPostRules(`${words(77)} #a #b #c`)).toEqual([]); // 80 words
    expect(checkPostRules(`${words(147)} #a #b #c`)).toEqual([]); // 150 words
  });

  it("rejects a post that is too short or too long, saying how many words it has", () => {
    expect(checkPostRules(`${words(76)} #a #b #c`)).toEqual([expect.stringContaining("it has 79")]);
    expect(checkPostRules(`${words(148)} #a #b #c`)).toEqual([expect.stringContaining("it has 151")]);
  });

  it("rejects fewer or more than three hashtags", () => {
    expect(checkPostRules(`${words(80)} #a #b`)).toEqual([expect.stringContaining("it has 2")]);
    expect(checkPostRules(`${words(80)} #a #b #c #d`)).toEqual([expect.stringContaining("it has 4")]);
  });

  it("does not count a number sign that is not a hashtag", () => {
    expect(checkPostRules(`${words(78)} C# issue#5 #a #b #c`)).toEqual([]);
  });

  it("rejects banned phrases whatever their case", () => {
    const reasons = checkPostRules(`${words(75)} Vibe Coded apps #a #b #c`);
    expect(reasons).toEqual([expect.stringContaining("vibe coded")]);
  });

  it.each(["see https://example.com/post", "visit www.example.org", "read my blog at hossam.dev/blog"])(
    "rejects a link in a topic post: %s",
    (link) => {
      expect(checkPostRules(`${words(75)} ${link} #a #b #c`)).toEqual([expect.stringContaining("links")]);
    },
  );

  it("allows the Instagram link in an hs.dhikr post, and bans the same text in a topic post", () => {
    const text = `${words(76)} ${INSTAGRAM_URL} #a #b #c`;
    expect(checkPostRules(text, "hsdhikr")).toEqual([]);
    expect(checkPostRules(text, "topic")).toEqual([expect.stringContaining("links")]);
  });

  it("requires every hs.dhikr post to link to the hs.dhikr Instagram", () => {
    expect(checkPostRules(`${words(77)} #a #b #c`, "hsdhikr")).toEqual([expect.stringContaining("Instagram")]);
    expect(checkPostRules(`${words(76)} https://example.com/other #a #b #c`, "hsdhikr")).toEqual([expect.stringContaining("Instagram")]);
  });

  it("requires the Instagram link exactly once, and not a longer address that merely starts with it", () => {
    expect(checkPostRules(`${words(75)} ${INSTAGRAM_URL} ${INSTAGRAM_URL} #a #b #c`, "hsdhikr")).toEqual([expect.stringContaining("exactly once")]);
    expect(checkPostRules(`${words(76)} ${INSTAGRAM_URL}xyz #a #b #c`, "hsdhikr")).toEqual([expect.stringContaining("exactly once")]);
    expect(checkPostRules(`${words(76)} (${INSTAGRAM_URL}) #a #b #c`, "hsdhikr")).toEqual([]);
  });

  it("catches the banned phrase however it is spelled", () => {
    for (const spelling of ["vibe-coded", "vibe  coded", "vibecoded", "vibe\ncoding"]) {
      expect(checkPostRules(`${words(76)} ${spelling} #a #b #c`)).toEqual([expect.stringContaining("vibe")]);
    }
  });

  it("counts a repeated hashtag once", () => {
    expect(checkPostRules(`${words(80)} #a #a #a`)).toEqual([expect.stringContaining("it has 1")]);
  });

  it("does not take tech names such as ASP.NET or Socket.io for links", () => {
    expect(checkPostRules(`${words(74)} ASP.NET Socket.io Vue.co #a #b #c`)).toEqual([]);
  });

  it("reports every rule that is broken", () => {
    expect(checkPostRules("too short vibe coded https://x.io")).toHaveLength(4);
  });

  it("does not take a Node.js style name for a link", () => {
    expect(checkPostRules(`${words(74)} Node.js Express.js Next.js #a #b #c`)).toEqual([]);
  });
});
