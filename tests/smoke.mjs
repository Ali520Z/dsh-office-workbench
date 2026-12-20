import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { OFFICE_TOOLS } from "../src/tools/index.js";
import { quotePath, uniqueSiblingPdf } from "../src/core/paths.js";

assert.ok(OFFICE_TOOLS.length >= 1, "the tool catalog must not be empty");
const toolNames = new Set();
const commandNames = new Set();
for (const pack of OFFICE_TOOLS) {
  assert.match(pack.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
  assert.ok(pack.tool?.name?.startsWith("office_"), `${pack.id}: tools must use the office_ family prefix`);
  assert.ok(!toolNames.has(pack.tool.name), `duplicate tool name: ${pack.tool.name}`);
  toolNames.add(pack.tool.name);
  assert.equal(pack.tool.parameters.type, "object");
  assert.equal(pack.tool.parameters.additionalProperties, false);
  assert.ok(Array.isArray(pack.tool.parameters.required));
  assert.equal(typeof pack.tool.execute, "function");
  assert.ok(pack.tool.output?.schema && typeof pack.tool.output.render === "function");
  for (const command of pack.commands ?? []) {
    assert.ok(!commandNames.has(command.name), `duplicate command name: ${command.name}`);
    commandNames.add(command.name);
    assert.equal(typeof command.handler, "function");
  }
}
assert.ok(toolNames.has("office_a3_to_a4_split"));
assert.ok(commandNames.has("a3toa4"));

assert.equal(quotePath('  "C:\\a b\\x.doc"  '), "C:\\a b\\x.doc");
assert.equal(quotePath("'C:\\a\\b.pdf'"), "C:\\a\\b.pdf");
assert.equal(quotePath("C:\\plain.docx"), "C:\\plain.docx");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "office-workbench-test-"));
try {
  const input = path.join(temp, "试卷.doc");
  const first = uniqueSiblingPdf(input);
  assert.equal(path.basename(first), "试卷_A4竖版拆分.pdf");
  fs.writeFileSync(first, "exists");
  const second = uniqueSiblingPdf(input);
  assert.equal(path.basename(second), "试卷_A4竖版拆分_2.pdf");
  assert.notEqual(first, second);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
console.log(`office-workbench smoke: ${OFFICE_TOOLS.length} tool, ${commandNames.size} command`);
