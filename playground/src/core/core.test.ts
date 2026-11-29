import { describe, expect, it } from "vitest";

const BANNED: RegExp[] = [
  /from\s+["']react["']/,
  /\bwindow\./,
  /\bdocument\./,
  /\blocalStorage\b/,
  /\bnew EventSource\b/,
  /\bnew FileReader\b/,
];

describe("core boundary", () => {
  it("stays free of React and browser-only globals", () => {
    const sources = import.meta.glob(["./*.ts", "!./*.test.ts"], {
      query: "?raw",
      import: "default",
      eager: true,
    }) as Record<string, string>;
    const offenders = Object.entries(sources).flatMap(([file, text]) =>
      BANNED.some((pattern) => pattern.test(text)) ? [file] : [],
    );
    expect(offenders).toEqual([]);
  });
});
