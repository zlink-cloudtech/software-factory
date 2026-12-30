#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import * as util from "node:util";
import { Findings, UsageError } from "./lib/findings.mjs";
import { loadSpec } from "./lib/spec.mjs";
import { checkDoc } from "./checks/doc.mjs";
import { checkL0 } from "./checks/l0.mjs";
import { checkL1 } from "./checks/l1.mjs";
import { checkDrawio } from "./checks/drawio.mjs";

const minimumVersion = "18.3";
const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 18 || (major === 18 && minor < 3)) {
  console.error(`archcheck requires Node.js ${minimumVersion} or later (found ${process.versions.node}).`);
  process.exit(2);
}

const commands = {
  doc: { check: checkDoc, flags: { strict: "boolean", draft: "boolean", level: "string" }, files: "<md>..." },
  l0: { check: checkL0, flags: { partial: "boolean" }, files: "<md>" },
  l1: { check: checkL1, flags: { partial: "boolean" }, files: "<md>" },
  drawio: { check: checkDrawio, flags: { doc: "string", images: "string", draft: "boolean" }, files: "<file.drawio>..." },
};
const helpText = {
  spec: "Override the default JSON specification",
  json: "Output findings and summary as JSON",
  strict: "Treat placeholders and TODO as errors",
  level: "Override the front matter level with L0, L1, or L2",
  partial: "Allow sections still to be written; check the sections already present",
  draft: "Draft mode: downgrade unresolved references that depend on pending artefacts",
  doc: "Check page references and numbering against this Markdown document",
  images: "Export directory for supplied diagrams (default: images/ beside each source)",
  help: "Show this help message and exit",
};
function usage(kind) {
  if (!Object.hasOwn(commands, kind)) return `Usage: archcheck <doc|l0|l1|drawio> [options]\nRequires Node.js ${minimumVersion} or later.`;
  const command = commands[kind];
  const flags = { ...command.flags, spec: "string", json: "boolean", help: "boolean" };
  return `Usage: archcheck ${kind} ${command.files} [options]\nRequires Node.js ${minimumVersion} or later.\n\n` + Object.entries(flags).map(([name, type]) =>
    `  --${name}${type === "string" ? " <value>" : ""}  ${helpText[name]}`).join("\n");
}
function main([kind, ...args]) {
  if (["--help", "-h"].includes(kind)) { console.log(usage()); return 0; }
  if (!Object.hasOwn(commands, kind)) throw new UsageError(usage());
  const {check, flags: supported} = commands[kind];
  const options = Object.fromEntries(Object.entries({ ...supported, spec: "string", json: "boolean" })
    .map(([name, type]) => [name, {type}]));
  options.help = { type: "boolean", short: "h" };
  let parsed;
  try { parsed = util.parseArgs({ args, options, allowPositionals: true }); }
  catch (error) { throw new UsageError(`${error.message}\n${usage(kind)}`); }
  const { values: flags, positionals: files } = parsed;
  if (flags.help) { console.log(usage(kind)); return 0; }
  if (flags.level !== undefined && !["L0", "L1", "L2"].includes(flags.level)) {
    throw new UsageError("--level must be L0, L1, or L2");
  }
  if (!files.length || ((kind === "l0" || kind === "l1") && files.length !== 1)) throw new UsageError(usage(kind));
  const findings = new Findings();
  const specPath = flags.spec ?? fileURLToPath(new URL(`../assets/specs/${kind}.json`, import.meta.url));
  let spec;
  try { spec = loadSpec(specPath, kind); } catch (error) {
    if (error instanceof UsageError) throw error;
    const prefix = kind === "drawio" ? "diagram" : kind;
    findings.add("ERROR", specPath, 1, `${prefix}-read`, `Cannot read structure spec: ${error.message}`);
  }
  if (spec && kind === "drawio") check(files, spec, flags, findings);
  if (spec && kind !== "drawio") {
    for (const file of files) {
      try { check(file, spec, flags, findings); } catch (error) {
        if (!error.code || error.code === "ERR_INVALID_ARG_TYPE") throw error;
        findings.add("ERROR", file, 1, `${kind}-read`, error.message);
      }
    }
  }
  console.log(findings.format(flags.json));
  return findings.exitCode;
}
try { process.exitCode = main(process.argv.slice(2)); } catch (error) {
  console.error(error instanceof UsageError ? error.message : `internal error: ${error.message}`);
  process.exitCode = 2;
}
