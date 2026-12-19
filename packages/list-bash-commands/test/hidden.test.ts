import { describe, expect, test } from "bun:test";
import { overlookedIn } from "./support/markers.ts";
import { trickyTexts } from "./support/trickyTexts.ts";

describe("every command that Bash started when these texts were recorded is in the list", () => {
  for (const [text, started] of trickyTexts) {
    test(JSON.stringify(text), () => {
      expect(overlookedIn(text, started)).toEqual([]);
    });
  }
});
