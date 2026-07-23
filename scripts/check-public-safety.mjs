#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, extname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tracked = execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard", "-z"], { cwd: repoRoot })
  .toString("utf8")
  .split("\0")
  .filter(Boolean);
const binaryExtensions = new Set([".png", ".jpg", ".jpeg", ".gif", ".pdf", ".docx", ".xlsx", ".zip"]);
const forbiddenNames = new Set([".env", ".env.generated", ".procurement-resources.json"]);
const patterns = [
  { name: "Feishu resource URL", regex: /https?:\/\/[^\s)]+\.(?:feishu|larksuite)\.cn\/(?:base|bitable|drive\/folder)\/[A-Za-z0-9_-]+/i },
  { name: "Feishu/GitHub/confirmation token", regex: /\b(?:ou_|ctk_|gh[opsu]_)[A-Za-z0-9_-]{8,}\b/ },
  { name: "Base field/table/view/workflow ID", regex: /\b(?:fld|tbl|vew|wkf)[A-Za-z0-9]{8,}\b/ },
  { name: "credential assignment", regex: /\b(?:app[_-]?secret|access[_-]?token|refresh[_-]?token|tenant[_-]?token)\s*[:=]\s*["']?(?!replace_|<|\$)[^\s"']+/i },
  { name: "real email address", regex: /\b[A-Z0-9._%+-]+@(?!example\.com\b|users\.noreply\.github\.com\b)[A-Z0-9.-]+\.[A-Z]{2,}\b/i }
];
const findings = [];

for (const file of tracked) {
  if (forbiddenNames.has(file) || forbiddenNames.has(file.split(/[\\/]/).at(-1))) {
    findings.push(`${file}: private local configuration must not be tracked`);
    continue;
  }
  if (binaryExtensions.has(extname(file).toLowerCase())) {
    findings.push(`${file}: binary artifacts require manual privacy review; public template keeps none by default`);
    continue;
  }
  const content = readFileSync(resolve(repoRoot, file), "utf8");
  for (const pattern of patterns) {
    if (pattern.regex.test(content)) findings.push(`${file}: ${pattern.name}`);
  }
}

if (findings.length) {
  console.error("Public safety check failed:");
  for (const finding of findings) console.error(`- ${finding}`);
  process.exit(1);
}

console.log(`Public safety check passed (${tracked.length} publishable files checked).`);
