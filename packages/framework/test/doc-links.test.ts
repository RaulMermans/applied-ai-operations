import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
// @ts-expect-error A repository script without type declarations.
import { brokenLinks } from "../../../scripts/check-doc-links.mjs";

it("the link check finds missing files and headings, and ignores code and external addresses", () => {
  const root = mkdtempSync(join(tmpdir(), "aao-links-"));
  try {
    writeFileSync(join(root, "b.md"), "# One `two`\n\n## Same\n\n## Same\n");
    writeFileSync(join(root, "a.md"), [
      "# Start", "[ok](b.md#one-two) [ok](b.md#same-1) [ok](#start) [web](https://example.com/x)",
      "`[code](missing-1.md)`", "```md", "[fenced](missing-2.md)", "```",
      "[bad](missing-3.md)", "[bad](b.md#same-2)", '<img src="missing-4.png">', "[bad](../outside.md)",
    ].join("\n"));
    expect(brokenLinks(root, ["a.md", "b.md"])).toEqual([
      "a.md:7 missing-3.md (missing)", "a.md:8 b.md#same-2 (no such heading)", "a.md:10 ../outside.md (outside the repository)", "a.md:9 missing-4.png (missing)",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
