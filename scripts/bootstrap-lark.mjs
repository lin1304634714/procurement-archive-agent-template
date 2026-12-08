#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "..");
const manifestPath = resolve(repoRoot, "resources", "procurement.manifest.json");
const localResourcePath = resolve(repoRoot, ".procurement-resources.json");
const generatedEnvPath = resolve(repoRoot, ".env.generated");
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
const argv = new Set(process.argv.slice(2));

if (argv.has("--help")) {
  console.log(`Usage:
  node scripts/bootstrap-lark.mjs --check   # read-only resource audit (default)
  node scripts/bootstrap-lark.mjs --apply   # create missing resources, then verify

The script never stores credentials. Generated resource IDs are written only to
.procurement-resources.json and .env.generated, both ignored by Git.`);
  process.exit(0);
}

if (argv.has("--check") && argv.has("--apply")) {
  throw new Error("Choose only one mode: --check or --apply");
}

const apply = argv.has("--apply");
const larkCliCandidates = [
  process.env.APPDATA
    ? resolve(process.env.APPDATA, "npm", "node_modules", "@larksuite", "cli", "scripts", "run.js")
    : "",
  resolve(dirname(process.execPath), "node_modules", "@larksuite", "cli", "scripts", "run.js")
].filter(Boolean);
const windowsCliScript = larkCliCandidates.find((candidate) => existsSync(candidate)) || "";
const larkExecutable = process.platform === "win32" && windowsCliScript && existsSync(windowsCliScript)
  ? process.execPath
  : "lark-cli";
const larkPrefixArgs = larkExecutable === process.execPath ? [windowsCliScript] : [];
const cliEnv = {
  ...process.env,
  LARKSUITE_CLI_NO_UPDATE_NOTIFIER: "1",
  LARKSUITE_CLI_NO_SKILLS_NOTIFIER: "1"
};
const created = [];
const warnings = [];

function rawSpawn(args) {
  return spawnSync(larkExecutable, [...larkPrefixArgs, ...args], {
    cwd: repoRoot,
    env: cliEnv,
    encoding: "utf8",
    windowsHide: true,
    shell: false
  });
}

function parsePayload(text) {
  const value = (text || "").trim();
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    const first = value.indexOf("{");
    const last = value.lastIndexOf("}");
    if (first >= 0 && last > first) return JSON.parse(value.slice(first, last + 1));
    return null;
  }
}

function errorMessage(payload, fallback = "lark-cli command failed") {
  return payload?.error?.message || payload?.message || fallback;
}

function lark(args, { allowFailure = false } = {}) {
  const result = rawSpawn(args);
  const payload = parsePayload(result.stdout) || parsePayload(result.stderr);
  const failed = result.status !== 0 || payload?.ok === false;
  if (failed && !allowFailure) {
    if (result.error?.code === "ENOENT") {
      throw new Error("lark-cli is not installed. Follow docs/feishu-cli-setup.md first.");
    }
    throw new Error(errorMessage(payload, result.stderr || result.error?.message));
  }
  return { ok: !failed, payload, status: result.status, stderr: result.stderr };
}

function dataOf(result) {
  return result?.payload?.data ?? result?.payload ?? {};
}

function isMissing(result) {
  if (result.ok) return false;
  const text = errorMessage(result.payload, result.stderr).toLowerCase();
  return ["not found", "no result", "does not exist", "未找到", "不存在"].some((part) => text.includes(part));
}

function sleep(milliseconds) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);
}

function chunks(items, size) {
  const output = [];
  for (let index = 0; index < items.length; index += size) output.push(items.slice(index, index + size));
  return output;
}

function readLocalResources() {
  if (!existsSync(localResourcePath)) return {};
  try {
    return JSON.parse(readFileSync(localResourcePath, "utf8"));
  } catch {
    warnings.push("Ignored invalid .procurement-resources.json; discovery will run again.");
    return {};
  }
}

function verifyAuth() {
  const version = rawSpawn(["--version"]);
  if (version.status !== 0) throw new Error("lark-cli is not installed. Follow docs/feishu-cli-setup.md first.");
  const status = lark(["auth", "status", "--json", "--verify"]);
  const payload = status.payload || {};
  if (!payload.verified || payload.identities?.user?.verified !== true) {
    throw new Error("No verified lark-cli user session. Complete lark-cli configuration and user authorization first.");
  }
  console.log("✓ lark-cli user authorization is valid");
}

function resolveByTitle(title) {
  return lark(["base", "+title-resolve", "--title", title, "--as", "user"], { allowFailure: true });
}

function resolveBase() {
  const local = readLocalResources();
  const localToken = local.base?.token;
  if (localToken) {
    const verified = lark(["base", "+base-get", "--base-token", localToken, "--as", "user"], { allowFailure: true });
    if (verified.ok) return { token: localToken, url: local.base?.url || "" };
    warnings.push("Saved Base token is no longer accessible; falling back to title discovery.");
  }

  let resolved = resolveByTitle(manifest.base.title);
  if (resolved.ok) {
    const info = dataOf(resolved);
    return { token: info.base_token, url: info.url || "" };
  }
  if (!isMissing(resolved)) throw new Error(errorMessage(resolved.payload, resolved.stderr));
  if (!apply) return null;

  const initialFields = manifest.base.table.fields.filter((field) => field.type !== "formula");
  lark([
    "base", "+base-create",
    "--name", manifest.base.title,
    "--table-name", manifest.base.table.name,
    "--fields", JSON.stringify(initialFields),
    "--time-zone", "Asia/Shanghai",
    "--as", "user"
  ]);
  created.push(`Base: ${manifest.base.title}`);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    sleep(800);
    resolved = resolveByTitle(manifest.base.title);
    if (resolved.ok) {
      const info = dataOf(resolved);
      return { token: info.base_token, url: info.url || "" };
    }
  }
  throw new Error("Base was created but could not be resolved by title. Run --check again shortly.");
}

function ensureTable(baseToken) {
  let response = lark(["base", "+table-list", "--base-token", baseToken, "--as", "user"]);
  let tables = dataOf(response).tables || [];
  let matches = tables.filter((table) => table.name === manifest.base.table.name);
  if (matches.length > 1) throw new Error(`Multiple tables named ${manifest.base.table.name}; refusing to guess.`);
  if (matches.length === 0) {
    if (!apply) return null;
    const initialFields = manifest.base.table.fields.filter((field) => field.type !== "formula");
    lark([
      "base", "+table-create",
      "--base-token", baseToken,
      "--name", manifest.base.table.name,
      "--fields", JSON.stringify(initialFields),
      "--as", "user"
    ]);
    created.push(`Table: ${manifest.base.table.name}`);
    response = lark(["base", "+table-list", "--base-token", baseToken, "--as", "user"]);
    tables = dataOf(response).tables || [];
    matches = tables.filter((table) => table.name === manifest.base.table.name);
  }
  return matches[0] || null;
}

function fieldDrift(expected, actual) {
  if (actual.type !== expected.type) return `type is ${actual.type}, expected ${expected.type}`;
  if (expected.multiple !== undefined && Boolean(actual.multiple) !== expected.multiple) {
    return `multiple is ${Boolean(actual.multiple)}, expected ${expected.multiple}`;
  }
  if (expected.options?.length) {
    const actualOptions = new Set((actual.options || []).map((option) => option.name));
    const missing = expected.options.map((option) => option.name).filter((name) => !actualOptions.has(name));
    if (missing.length) return `missing select options: ${missing.join(", ")}`;
  }
  return null;
}

function ensureFields(baseToken, tableId) {
  let response = lark(["base", "+field-list", "--base-token", baseToken, "--table-id", tableId, "--as", "user"]);
  let fields = dataOf(response).fields || [];
  const byName = new Map(fields.map((field) => [field.name, field]));
  const drift = [];

  for (const expected of manifest.base.table.fields) {
    const actual = byName.get(expected.name);
    if (!actual) {
      if (!apply) {
        drift.push(`${expected.name}: missing`);
        continue;
      }
      const args = [
        "base", "+field-create",
        "--base-token", baseToken,
        "--table-id", tableId,
        "--json", JSON.stringify(expected),
        "--as", "user"
      ];
      if (expected.type === "formula") args.push("--i-have-read-guide");
      lark(args);
      created.push(`Field: ${expected.name}`);
      continue;
    }
    const message = fieldDrift(expected, actual);
    if (message) drift.push(`${expected.name}: ${message}`);
  }

  if (drift.length) {
    throw new Error(`Schema drift requires manual review:\n- ${drift.join("\n- ")}`);
  }

  if (created.some((item) => item.startsWith("Field:"))) {
    response = lark(["base", "+field-list", "--base-token", baseToken, "--table-id", tableId, "--as", "user"]);
    fields = dataOf(response).fields || [];
  }
  console.log(`✓ ${fields.length} Base fields checked`);
  return fields;
}

function ensureView(baseToken, tableId, fields) {
  const desired = manifest.base.view;
  let response = lark(["base", "+view-list", "--base-token", baseToken, "--table-id", tableId, "--as", "user"]);
  let views = dataOf(response).views || [];
  let matches = views.filter((view) => view.name === desired.name && view.type === desired.type);
  if (matches.length > 1) throw new Error(`Multiple views named ${desired.name}; refusing to guess.`);
  let wasCreated = false;
  if (matches.length === 0) {
    if (!apply) return null;
    lark([
      "base", "+view-create",
      "--base-token", baseToken,
      "--table-id", tableId,
      "--json", JSON.stringify({ name: desired.name, type: desired.type }),
      "--as", "user"
    ]);
    created.push(`View: ${desired.name}`);
    wasCreated = true;
    response = lark(["base", "+view-list", "--base-token", baseToken, "--table-id", tableId, "--as", "user"]);
    views = dataOf(response).views || [];
    matches = views.filter((view) => view.name === desired.name && view.type === desired.type);
  }
  const view = matches[0];
  if (wasCreated && view) {
    lark([
      "base", "+view-set-group",
      "--base-token", baseToken,
      "--table-id", tableId,
      "--view-id", view.id,
      "--json", JSON.stringify({ group_config: desired.group.map((field) => ({ field, desc: false })) }),
      "--as", "user"
    ]);
    lark([
      "base", "+view-set-visible-fields",
      "--base-token", baseToken,
      "--table-id", tableId,
      "--view-id", view.id,
      "--json", JSON.stringify({ visible_fields: desired.visibleFields }),
      "--as", "user"
    ]);
  } else if (view) {
    const idToName = new Map(fields.map((field) => [field.id, field.name]));
    const actualGroup = (view._meta?.group || []).map((id) => idToName.get(id) || id);
    if (JSON.stringify(actualGroup) !== JSON.stringify(desired.group)) {
      warnings.push(`View ${desired.name} exists but its grouping differs from the manifest; it was not overwritten.`);
    }
  }
  if (view) console.log(`✓ View checked: ${desired.name}`);
  return view || null;
}

function ensureForm(baseToken, tableId, fields) {
  const desired = manifest.base.form;
  let response = lark(["base", "+form-list", "--base-token", baseToken, "--table-id", tableId, "--as", "user"]);
  let forms = dataOf(response).forms || [];
  let matches = forms.filter((form) => form.name === desired.name);
  if (matches.length > 1) throw new Error(`Multiple forms named ${desired.name}; refusing to guess.`);
  let wasCreated = false;
  if (matches.length === 0) {
    if (!apply) return null;
    lark([
      "base", "+form-create",
      "--base-token", baseToken,
      "--table-id", tableId,
      "--name", desired.name,
      "--description", desired.description,
      "--as", "user"
    ]);
    created.push(`Form: ${desired.name}`);
    wasCreated = true;
    response = lark(["base", "+form-list", "--base-token", baseToken, "--table-id", tableId, "--as", "user"]);
    forms = dataOf(response).forms || [];
    matches = forms.filter((form) => form.name === desired.name);
  }
  const form = matches[0];
  if (!form) return null;

  let questionResponse = lark([
    "base", "+form-questions-list",
    "--base-token", baseToken,
    "--table-id", tableId,
    "--form-id", form.id,
    "--as", "user"
  ]);
  let questions = dataOf(questionResponse).questions || [];
  const fieldNameById = new Map(fields.map((field) => [field.id, field.name]));
  const desiredByField = new Map(desired.questions.map((question) => [question.field, question]));
  const presentFields = new Set(questions.map((question) => fieldNameById.get(question.id)).filter(Boolean));
  const missingDesired = desired.questions.filter((question) => !presentFields.has(question.field));

  if (missingDesired.length) {
    throw new Error(`Form ${desired.name} is missing existing table fields: ${missingDesired.map((item) => item.field).join(", ")}. Add them in the Base UI, then rerun.`);
  }

  const extras = questions.filter((question) => !desiredByField.has(fieldNameById.get(question.id)));
  if (wasCreated && extras.length) {
    for (const batch of chunks(extras.map((question) => question.id), 10)) {
      lark([
        "base", "+form-questions-delete",
        "--base-token", baseToken,
        "--table-id", tableId,
        "--form-id", form.id,
        "--question-ids", JSON.stringify(batch),
        "--as", "user",
        "--yes"
      ]);
    }
    questionResponse = lark([
      "base", "+form-questions-list",
      "--base-token", baseToken,
      "--table-id", tableId,
      "--form-id", form.id,
      "--as", "user"
    ]);
    questions = dataOf(questionResponse).questions || [];
  } else if (extras.length) {
    warnings.push(`Form ${desired.name} has ${extras.length} extra questions; existing forms are never destructively trimmed.`);
  }

  if (apply) {
    const updates = questions
      .map((question) => {
        const expected = desiredByField.get(fieldNameById.get(question.id));
        return expected ? {
          id: question.id,
          title: expected.title,
          description: expected.description,
          required: expected.required
        } : null;
      })
      .filter(Boolean);
    for (const batch of chunks(updates, 10)) {
      lark([
        "base", "+form-questions-update",
        "--base-token", baseToken,
        "--table-id", tableId,
        "--form-id", form.id,
        "--questions", JSON.stringify(batch),
        "--as", "user"
      ]);
    }
  }
  console.log(`✓ Form checked: ${desired.name}`);
  return form;
}

function workflowDefinition(fields) {
  const byName = new Map(fields.map((field) => [field.name, field.id]));
  const required = ["采购物品", "数量", "购买负责人"];
  const missing = required.filter((name) => !byName.has(name));
  if (missing.length) throw new Error(`Cannot construct workflow; missing fields: ${missing.join(", ")}`);
  return {
    client_token: `procurement-bootstrap-${Date.now()}`,
    title: manifest.base.workflow.title,
    steps: [
      {
        id: "step_new_purchase",
        type: "AddRecordTrigger",
        title: "新增采购记录时触发",
        next: "step_set_pending",
        data: {
          table_name: manifest.base.table.name,
          watched_field_name: "采购物品"
        }
      },
      {
        id: "step_set_pending",
        type: "SetRecordAction",
        title: "设置为待购买",
        next: "step_notify_owner",
        data: {
          table_name: manifest.base.table.name,
          ref_info: { step_id: "step_new_purchase" },
          field_values: [
            {
              field_name: "采购状态",
              value: [{ value_type: "option", value: { name: "待购买" } }]
            }
          ]
        }
      },
      {
        id: "step_notify_owner",
        type: "LarkMessageAction",
        title: "提醒采购负责人",
        next: null,
        data: {
          receiver: [{ value_type: "ref", value: `$.step_new_purchase.${byName.get("购买负责人")}` }],
          send_to_everyone: false,
          title: [{ value_type: "text", value: "新的采购申请待处理" }],
          content: [
            { value_type: "text", value: "商品：" },
            { value_type: "ref", value: `$.step_new_purchase.${byName.get("采购物品")}` },
            { value_type: "text", value: "\n数量：" },
            { value_type: "ref", value: `$.step_new_purchase.${byName.get("数量")}` },
            { value_type: "text", value: "\n状态：待购买\n请及时查看并跟进采购。" }
          ],
          btn_list: [
            {
              text: "查看采购记录",
              btn_action: "openLink",
              link: [{ value_type: "ref", value: "$.step_new_purchase.recordLink" }]
            }
          ]
        }
      }
    ]
  };
}

function ensureWorkflow(baseToken, fields) {
  const desired = manifest.base.workflow;
  let response = lark(["base", "+workflow-list", "--base-token", baseToken, "--as", "user"]);
  let items = dataOf(response).items || [];
  let matches = items.filter((workflow) => workflow.title === desired.title);
  if (matches.length > 1) throw new Error(`Multiple workflows named ${desired.title}; refusing to guess.`);
  if (matches.length === 0) {
    if (!apply) return null;
    const result = lark([
      "base", "+workflow-create",
      "--base-token", baseToken,
      "--json", JSON.stringify(workflowDefinition(fields)),
      "--as", "user"
    ]);
    let workflowId = dataOf(result).workflow_id;
    if (!workflowId) {
      response = lark(["base", "+workflow-list", "--base-token", baseToken, "--as", "user"]);
      items = dataOf(response).items || [];
      workflowId = items.find((workflow) => workflow.title === desired.title)?.workflow_id;
    }
    if (!workflowId) throw new Error("Workflow was created but its ID could not be resolved.");
    lark(["base", "+workflow-enable", "--base-token", baseToken, "--workflow-id", workflowId, "--as", "user"]);
    created.push(`Workflow: ${desired.title}`);
    matches = [{ workflow_id: workflowId, title: desired.title, status: "enabled" }];
  }
  const workflow = matches[0];
  if (workflow?.status !== desired.status) {
    if (apply && desired.status === "enabled") {
      lark(["base", "+workflow-enable", "--base-token", baseToken, "--workflow-id", workflow.workflow_id, "--as", "user"]);
    } else {
      warnings.push(`Workflow ${desired.title} is ${workflow?.status || "unknown"}, expected ${desired.status}.`);
    }
  }
  if (workflow) {
    const definition = lark([
      "base", "+workflow-get",
      "--base-token", baseToken,
      "--workflow-id", workflow.workflow_id,
      "--as", "user"
    ]);
    const stepTypes = new Set((dataOf(definition).steps || []).map((step) => step.type));
    if (!stepTypes.has("SetRecordAction") || !stepTypes.has("LarkMessageAction")) {
      warnings.push(`Workflow ${desired.title} exists but differs from the manifest; it was not overwritten.`);
    }
    console.log(`✓ Workflow checked: ${desired.title}`);
  }
  return workflow || null;
}

function normalizeHighlightedTitle(value) {
  return (value || "").replace(/<[^>]+>/g, "").trim();
}

function searchOwnedFolder(name) {
  const result = lark([
    "drive", "+search",
    "--query", name,
    "--doc-types", "folder",
    "--only-title",
    "--mine",
    "--as", "user"
  ]);
  const matches = (dataOf(result).results || []).filter((item) => {
    return item.result_meta?.doc_types === "FOLDER" && normalizeHighlightedTitle(item.title_highlighted) === name;
  });
  if (matches.length > 1) throw new Error(`Multiple owned folders named ${name}; refusing to guess.`);
  return matches[0]?.result_meta || null;
}

function ensureFolders() {
  const output = {};
  for (const desired of manifest.drive.folders) {
    let folder = searchOwnedFolder(desired.name);
    if (!folder && apply) {
      const result = lark(["drive", "+create-folder", "--name", desired.name, "--as", "user"]);
      const info = dataOf(result);
      folder = { token: info.token || info.folder_token, url: info.url || "" };
      if (!folder.token) folder = searchOwnedFolder(desired.name);
      created.push(`Drive folder: ${desired.name}`);
    }
    if (!folder) {
      output[desired.key] = null;
      continue;
    }
    output[desired.key] = { token: folder.token, url: folder.url || "" };
    console.log(`✓ Drive folder checked: ${desired.name}`);
  }
  return output;
}

function writeLocalResources(resources) {
  const payload = {
    generatedAt: new Date().toISOString(),
    manifestVersion: manifest.version,
    ...resources
  };
  writeFileSync(localResourcePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  const envLines = [
    `PROCUREMENT_BASE_TITLE=${manifest.base.title}`,
    `PROCUREMENT_BASE_TOKEN=${resources.base.token}`,
    `PROCUREMENT_TABLE_ID=${resources.base.tableId}`,
    `PROCUREMENT_FORM_ID=${resources.base.formId || ""}`,
    `PROCUREMENT_WORKFLOW_ID=${resources.base.workflowId || ""}`,
    `INVOICE_ARCHIVE_FOLDER_TOKEN=${resources.drive.invoiceArchive?.token || ""}`,
    `ACCEPTANCE_ARCHIVE_FOLDER_TOKEN=${resources.drive.acceptanceArchive?.token || ""}`
  ];
  writeFileSync(generatedEnvPath, `${envLines.join("\n")}\n`, "utf8");
}

function missingSummary(resources) {
  const missing = [];
  if (!resources.base) missing.push(`Base ${manifest.base.title}`);
  if (resources.base && !resources.base.tableId) missing.push(`table ${manifest.base.table.name}`);
  if (resources.base && !resources.base.viewId) missing.push(`view ${manifest.base.view.name}`);
  if (resources.base && !resources.base.formId) missing.push(`form ${manifest.base.form.name}`);
  if (resources.base && !resources.base.workflowId) missing.push(`workflow ${manifest.base.workflow.title}`);
  for (const folder of manifest.drive.folders) {
    if (!resources.drive?.[folder.key]) missing.push(`Drive folder ${folder.name}`);
  }
  return missing;
}

function main() {
  console.log(`Procurement archive bootstrap (${apply ? "apply" : "read-only check"})`);
  verifyAuth();
  const baseInfo = resolveBase();
  const resources = { base: null, drive: {} };

  if (baseInfo) {
    const table = ensureTable(baseInfo.token);
    if (table) {
      const fields = ensureFields(baseInfo.token, table.id);
      const view = ensureView(baseInfo.token, table.id, fields);
      const form = ensureForm(baseInfo.token, table.id, fields);
      const workflow = ensureWorkflow(baseInfo.token, fields);
      resources.base = {
        title: manifest.base.title,
        token: baseInfo.token,
        url: baseInfo.url,
        tableId: table.id,
        viewId: view?.id || null,
        formId: form?.id || null,
        workflowId: workflow?.workflow_id || null
      };
    }
  }
  resources.drive = ensureFolders();
  const missing = missingSummary(resources);

  if (warnings.length) {
    console.log("\nWarnings:");
    for (const warning of warnings) console.log(`- ${warning}`);
  }
  if (missing.length) {
    console.log("\nMissing resources:");
    for (const item of missing) console.log(`- ${item}`);
    if (!apply) console.log("\nRun `npm run setup:lark` to create missing resources.");
    process.exitCode = 2;
    return;
  }
  if (apply) writeLocalResources(resources);
  console.log(`\n✓ All declared resources are available${apply ? "; local resource mapping was generated" : ""}.`);
  if (created.length) {
    console.log("Created:");
    for (const item of created) console.log(`- ${item}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`\nBootstrap failed: ${error.message}`);
  process.exitCode = 1;
}
