import { normalize as normpath } from "node:path/posix";
import { checkStructure, imageIn, sectionLines } from "../lib/structure.mjs";
import { matchingTables, namedRows, tableCells, visibleText, lineText, containsUnsupported } from "../lib/markdown.mjs";
import { fold, repr, unquote } from "../lib/findings.mjs";
import { fullMatch } from "../lib/spec.mjs";

const componentName = value => fold(value).replace(/[\s-]+/g, "");
function selectedBaseline(fields, spec, component) {
  for (const [key, {value}] of fields.get(spec.baseline_field)?.entries ?? []) {
    const index = value.lastIndexOf("@");
    const selected = spec.selected_key.test(key) || (component && componentName(key) === componentName(component));
    if (selected && index > 0 && /^[0-9a-f]+$/i.test(value.slice(index + 1))) return true;
  }
  return false;
}
function* scenarioRows([labels, rows], roles, firstLine) {
  const name = labels.indexOf(roles.scenario), phase = labels.indexOf(roles.phase);
  for (const [offset, cells] of rows) if (cells[name]) yield [firstLine + offset, cells[name], fold(cells[phase])];
}
function imageIdentity(target) {
  return target.includes("://") || target.startsWith("//") || target.startsWith("data:")
    ? target : normpath(unquote(target.split(/[?#]/, 1)[0]));
}
function checkFlows(flows, {body, headings, spec, definitions, images, emit, partial}) {
  const lines = sectionLines(body, flows);
  const rows = Array.from(matchingTables(lines, spec.scenario_columns, definitions))
    .flatMap(table => [...scenarioRows(table, spec.scenario_table_roles, flows.index + 2)]);
  const listed = new Set(rows.map(([, label]) => fold(label)));
  const firstPhase = rows.filter(([, , phase]) => phase === spec.first_phase);
  const firstNames = new Set(firstPhase.map(([, label]) => fold(label)));
  const columns = spec.tables.errors, uncertain = containsUnsupported(lines);
  const hasErrorTable = body => Array.from(matchingTables(body, columns, definitions)).some(table => namedRows(table, columns[0]) > 0);
  if (!partial && !uncertain && !hasErrorTable(lines)) {
    emit("ERROR", flows.index + 1, "error-table", `Key Flows needs an error-semantics table with columns: ${columns.join(", ")}.`);
  }
  const names = new Set(), owners = new Map();
  let documented = 0;
  for (const scenario of headings) {
    if (scenario.index >= flows.end || scenario.parent !== flows.index || scenario.depth !== flows.depth + 1) continue;
    const lines = sectionLines(body, scenario), name = fold(scenario.visible);
    const errorTable = hasErrorTable(lines);
    const tableOnly = errorTable && lines.every(line => !lineText(line).trim() || tableCells(line).length);
    if (spec.non_scenario_headings.has(name) || fullMatch(spec.shared_error, scenario.visible) || (!listed.has(name) && tableOnly)) continue;
    names.add(name);
    const diagrams = new Map(images.filter(([line]) => imageIn(scenario, line)).map(([line, target]) => [target, line]));
    if (diagrams.size && (!listed.has(name) || firstNames.has(name))) documented++;
    if (!partial) {
      if (!diagrams.size && !containsUnsupported(lines)) emit("ERROR", scenario.index + 1, "scenario-image",
        `Scenario ${repr(scenario.title)} needs an image reference.`);
      for (const [target, line] of diagrams) {
        const key = imageIdentity(target), other = owners.get(key);
        if (!other) owners.set(key, scenario);
        else if (other !== scenario) emit("ERROR", line, "scenario-image-shared",
          `Scenario ${repr(scenario.title)} shares ${repr(target)} with ${repr(other.title)} at line ${other.index + 1}.`);
      }
    }
    if (!errorTable) emit("WARN", scenario.index + 1, "error-table",
      `Scenario ${repr(scenario.title)} has no local error-semantics table; a shared table is allowed.`);
  }
  if (!partial && !uncertain && firstPhase.length > documented) emit("ERROR", flows.index + 1, "scenario-coverage",
    `${firstPhase.length} first-phase scenarios require at least ${firstPhase.length} scenario subsections with images; found ${documented}.`);
  for (const [line, label, phase] of rows) {
    if (!phase) emit("ERROR", line, "scenario-phase", `Scenario ${repr(label)} needs an inclusion phase.`);
    else if (phase !== spec.first_phase && !spec.phase_patterns.some(pattern => fullMatch(pattern, phase))) {
      emit("ERROR", line, "scenario-phase", `Scenario ${repr(label)} has invalid phase ${repr(phase)}; use phase_values from the structure spec.`);
    } else if (!partial && spec.in_scope_phases.has(phase) && !names.has(fold(label))) {
      emit("WARN", line, "scenario-section", `In-scope scenario ${repr(label)} has no subsection.`);
    }
  }
}
function checkDetails(context) {
  const {found, fields, spec, emit, body, targets} = context;
  if (found.has("flows")) checkFlows(found.get("flows"), context);
  const internal = found.get("internal");
  if (internal) {
    const component = fullMatch(spec.sections_by_id.get("internal").match, internal.visible)?.groups?.component;
    if (!selectedBaseline(fields, spec, component)) emit("WARN", internal.index + 1, "internal-selection", "Internal collaboration has no selected component key in code_baseline.");
  }
  const technical = found.get("technical");
  if (technical) {
    const hasText = sectionLines(body, technical).some(line => lineText(line).trim() && !/^ {0,3}#{1,6}[ \t]/.test(lineText(line)));
    const linked = targets.some(([, kind, target, label]) => kind === "link" && target && !target.startsWith("#") && spec.selection_link.test(`${target} ${visibleText(label)}`));
    if (hasText && !linked) emit("WARN", technical.index + 1, "selection-link", "Link to the technology selection document when applicable.");
  }
}
export function checkL1(file, spec, flags, findings) {
  checkStructure(file, "L1", spec, flags, findings.forFile(file, "l1"), checkDetails);
}
