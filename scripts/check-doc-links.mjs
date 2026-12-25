import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** Every relative link, image, and heading anchor in tracked Markdown must resolve. External URLs are not contacted. */
const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const listed = (...args) => execFileSync("git", ["ls-files", "-z", ...args], { cwd: ROOT, encoding: "utf8" }).split("\0").filter(Boolean);

/** Blank out code, but keep line numbers. */
const prose = (text) => text
  .replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\2[^\n]*$/gm, (block) => block.replace(/[^\n]/g, " "))
  .replace(/(`+)(?!`)[^\n]*?[^`\n]\1(?!`)/g, (code) => " ".repeat(code.length));

/** GitHub's heading ids. A repeated heading gets a numbered suffix. */
export function headingIds(text) {
  const withoutFences = text.replace(/^( {0,3})(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\2[^\n]*$/gm, "");
  const seen = new Map();
  const ids = new Set([...withoutFences.matchAll(/\b(?:id|name)="([^"]+)"/g)].map((match) => match[1]));
  for (const [, heading] of withoutFences.matchAll(/^ {0,3}#{1,6}\s+(.+?)\s*#*$/gm)) {
    const plain = heading.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "");
    const slug = plain.toLowerCase().replace(/[^\p{L}\p{N}\p{M}\p{Pc}\- ]/gu, "").replaceAll(" ", "-");
    const count = seen.get(slug) ?? 0;
    seen.set(slug, count + 1);
    ids.add(count === 0 ? slug : `${slug}-${count}`);
  }
  return ids;
}

export function linkTargets(text) {
  const body = prose(text);
  const patterns = [/\]\(\s*<([^>]+)>[^)]*\)/g, /\]\(\s*([^()\s<]+(?:\([^()\s]*\)[^()\s]*)*)(?:\s+"[^"]*")?\s*\)/g, /^ {0,3}\[[^\]]+\]:\s+<?([^\s>]+)>?/gm, /\b(?:src|href|srcset)="([^"]+)"/g];
  return patterns.flatMap((pattern) => [...body.matchAll(pattern)].map((match) => ({ target: match[1], line: body.slice(0, match.index).split("\n").length })));
}

export function brokenLinks(root, files) {
  const broken = [];
  const ids = new Map();
  for (const file of files) {
    for (const { target, line } of linkTargets(readFileSync(join(root, file), "utf8"))) {
      if (/^[a-z][a-z0-9+.-]*:|^\/\//i.test(target)) continue;
      const [path, anchor] = target.split("#");
      const resolved = path === "" ? file : normalize(join(dirname(file), decodeURIComponent(path.split("?")[0])));
      const report = (reason) => broken.push(`${file}:${line} ${target} (${reason})`);
      if (resolved.startsWith("..") || path.startsWith("/")) { report("outside the repository"); continue; }
      if (!existsSync(join(root, resolved))) { report("missing"); continue; }
      if (!anchor || !resolved.endsWith(".md") || statSync(join(root, resolved)).isDirectory()) continue;
      if (!ids.has(resolved)) ids.set(resolved, headingIds(readFileSync(join(root, resolved), "utf8")));
      if (!ids.get(resolved).has(decodeURIComponent(anchor))) report("no such heading");
    }
  }
  return broken;
}

if (process.argv[1] && relative(process.argv[1], fileURLToPath(import.meta.url)) === "") {
  const files = listed("*.md").filter((file) => existsSync(join(ROOT, file)));
  const broken = brokenLinks(ROOT, files);
  for (const item of broken) process.stderr.write(`BROKEN_LINK ${item}\n`);
  process.stdout.write(`DOC_LINKS ${files.length} files, ${broken.length} broken\n`);
  if (broken.length > 0) process.exitCode = 1;
}
