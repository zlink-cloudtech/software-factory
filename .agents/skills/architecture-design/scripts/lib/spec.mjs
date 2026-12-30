import { extname } from "node:path";
import { readText, UsageError, escapeRegex, fold, repr } from "./findings.mjs";
import { visibleText } from "./markdown.mjs";
import { FIELDS } from "./frontmatter.mjs";

const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const string = value => typeof value === "string";
const nonEmpty = value => string(value) && Boolean(value.trim());
function requireKeys(spec, required, label = "spec") {
  if (!object(spec)) throw new UsageError(`${label} must be a JSON object`);
  const missing = Object.keys(required).filter(key => !Object.hasOwn(spec, key));
  if (missing.length) throw new UsageError(`${label} is missing required keys: ${missing.join(", ")}`);
  const wrong = Object.entries(required).filter(([key, test]) => !test(spec[key]));
  if (wrong.length) throw new UsageError(`${label} keys have the wrong type: ${wrong.map(([key]) => key).join(", ")}`);
}
export function compilePattern(value, label, flags = "") {
  if (!nonEmpty(value)) throw new UsageError(`${label} must be non-empty text`);
  try {
    const source = value.replaceAll("(?P<", "(?<").replace(/\(\?P=([A-Za-z_]\w*)\)/g, "\\k<$1>").replaceAll("\\Z", "$");
    return new RegExp(source, flags);
  } catch (error) { throw new UsageError(`${label} is not a valid regular expression: ${error.message}`); }
}
const fullPatterns = new WeakMap();
export function fullMatch(pattern, text) {
  if (!fullPatterns.has(pattern)) fullPatterns.set(pattern, new RegExp(`^(?:${pattern.source})$`, pattern.flags));
  return fullPatterns.get(pattern).exec(text);
}
const normal = value => fold(visibleText(value));

const DATE_DIRECTIVES = { Y: "[0-9]{4}", y: "[0-9]{2}", m: "[0-9]{2}", d: "[0-9]{2}", "%": "%" };
function dateReader(format) {
  let expression = "";
  const parts = [];
  for (let i = 0; i < format.length; i++) {
    const char = format[i];
    if (char !== "%") { expression += escapeRegex(char); continue; }
    const directive = format[++i];
    if (!Object.hasOwn(DATE_DIRECTIVES, directive)) throw new UsageError(`Invalid date_format: unsupported directive %${directive ?? ""}`);
    if (directive === "%") { expression += "%"; continue; }
    expression += `(${DATE_DIRECTIVES[directive]})`;
    parts.push(directive);
  }
  const pattern = new RegExp(`^${expression}$`);
  return value => {
    const match = pattern.exec(value);
    if (!match) return null;
    const data = Object.fromEntries(parts.map((part, index) => [part, Number(match[index + 1])]));
    const year = data.Y ?? (data.y === undefined ? 1900 : data.y + (data.y < 69 ? 2000 : 1900));
    const month = data.m ?? 1, day = data.d ?? 1;
    const date = new Date(0);
    date.setUTCFullYear(year, month - 1, day);
    return year >= 1 && date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day ? date.getTime() : null;
  };
}
function docSpec(spec) {
  requireKeys(spec, { risks: nonEmpty, limitations: nonEmpty, confirmations: nonEmpty });
  if (Object.hasOwn(spec, "draft_marker_pattern")) {
    spec.draft_marker = compilePattern(spec.draft_marker_pattern, "draft_marker_pattern", "i");
  }
  const overrides = spec.front_matter_fields ?? {};
  if (!object(overrides)) throw new UsageError("front_matter_fields must be a JSON object");
  const unknown = Object.keys(overrides).filter(key => !FIELDS.includes(key)).sort();
  if (unknown.length) throw new UsageError(`front_matter_fields has unknown keys: ${unknown.join(", ")}`);
  const names = Object.fromEntries(FIELDS.map(key => [key, Object.hasOwn(overrides, key) ? overrides[key] : key]));
  for (const [key, name] of Object.entries(names)) if (!nonEmpty(name)) throw new UsageError(`front_matter_fields.${key} must be non-empty text`);
  if (new Set(Object.values(names)).size !== FIELDS.length) throw new UsageError("front_matter_fields names must be unique");
  spec.front_matter_fields = names;
  spec.date_format ??= "%Y-%m-%d";
  if (!nonEmpty(spec.date_format)) throw new UsageError("date_format must be non-empty text");
  spec.dateReader = dateReader(spec.date_format);
}
function levelSpec(spec, level) {
  requireKeys(spec, { title_pattern: string, sections: Array.isArray, ...(level === "l1" ? { tables: object, selection_link_pattern: string, selected_baseline_key_pattern: string } : {}) });
  const tables = spec.tables ?? {};
  if (!object(tables)) throw new UsageError("tables must be a JSON object");
  for (const [index, section] of spec.sections.entries()) {
    requireKeys(section, { id: string, depth: Number.isInteger }, `section ${index + 1}`);
    const label = `section ${index + 1} (${section.id})`;
    if (!("heading" in section || "pattern" in section)) throw new UsageError(`${label} needs heading or pattern`);
    for (const key of ["heading", "pattern", "parent"]) {
      if (key in section && !nonEmpty(section[key])) throw new UsageError(`${label}.${key} must be non-empty text`);
    }
    for (const key of ["required", "require_image"]) {
      if (key in section && typeof section[key] !== "boolean") throw new UsageError(`${label}.${key} must be true or false`);
    }
    const legacy = section.id === "flows" ? "scenario" : section.id;
    if (!("require_table" in section) && legacy in tables) section.require_table = tables[legacy];
    if ("require_table" in section) {
      const table = Array.isArray(section.require_table) ? { columns: section.require_table } : section.require_table;
      requireKeys(table, { columns: Array.isArray }, `${label}.require_table`);
      if (!table.columns.length || !table.columns.every(nonEmpty)) throw new UsageError(`${label}.require_table.columns must be a non-empty list of column names`);
      const minimum = table.min_rows ?? 1;
      if (!Number.isInteger(minimum) || minimum < 0) throw new UsageError(`${label}.require_table.min_rows must be a non-negative integer`);
      section.require_table = { columns: table.columns, min_rows: minimum };
    }
    const condition = section.require_section_if_marker;
    if ("require_section_if_marker" in section) {
      const name = `${label}.require_section_if_marker`;
      requireKeys(condition, { column: nonEmpty, marker: nonEmpty, section: nonEmpty }, name);
      if (!section.require_table?.columns.map(normal).includes(normal(condition.column))) throw new UsageError(`${name}.column must name a column in require_table`);
    }
  }
  spec.title = compilePattern(spec.title_pattern, "title_pattern");
  if (!nonEmpty(spec.level_field ?? "level")) throw new UsageError("level_field must be non-empty text");
  const ids = new Set();
  for (const section of spec.sections) {
    if (ids.has(section.id) || (section.parent && !ids.has(section.parent))) throw new UsageError(`section ${section.id}: duplicate id, or parent ${repr(section.parent)} is not an earlier section id`);
    if (section.depth < 2 || section.depth > 6) throw new UsageError(`Invalid depth for ${section.id}.`);
    section.match = "pattern" in section ? compilePattern(section.pattern, `section ${section.id} pattern`, "i") : new RegExp(escapeRegex(visibleText(section.heading)), "i");
    ids.add(section.id);
  }
  const expected = level === "l0" ? ["split", "risks", "refactoring"] : ["flows", "internal", "technical", "refactoring"];
  const missing = expected.filter(id => !ids.has(id)).sort();
  if (missing.length) throw new UsageError(`Missing section ids: ${missing.join(", ")}.`);
  spec.sections_by_id = new Map(spec.sections.map(section => [section.id, section]));
  for (const section of spec.sections) {
    const target = section.require_section_if_marker?.section;
    if (target && !spec.sections_by_id.has(target)) throw new UsageError(`section ${repr(section.id)} references an unknown required section ${repr(target)}`);
  }
  if (level !== "l1") return;
  requireKeys(tables, { errors: Array.isArray }, "tables");
  if (!tables.errors.length || !tables.errors.every(nonEmpty)) throw new UsageError("tables.errors must be a non-empty list of column names");
  spec.scenario_columns = spec.sections_by_id.get("flows").require_table?.columns ?? ["Scenario", "Source", "Phase"];
  if (spec.scenario_columns.length < 2) throw new UsageError("The Key Flows table needs scenario and phase column names");
  const roles = spec.scenario_table_roles ?? { scenario: "Scenario", phase: "Phase" };
  requireKeys(roles, { scenario: string, phase: string }, "scenario_table_roles");
  const [scenario, phase] = [normal(roles.scenario), normal(roles.phase)];
  if (scenario === phase || ![scenario, phase].every(role => spec.scenario_columns.map(normal).includes(role))) {
    throw new UsageError("scenario_table_roles must identify two distinct headers in the Key Flows table");
  }
  spec.scenario_table_roles = { scenario, phase };
  const phases = spec.phase_values ?? { first_phase: "First phase", validate_per: "Validate per .+", not_included: String.raw`Not included \(.*\S.*\)` };
  requireKeys(phases, { first_phase: string, validate_per: string, not_included: string }, "phase_values");
  const first = visibleText(phases.first_phase);
  if (!first) throw new UsageError("phase_values.first_phase must be non-empty text");
  spec.first_phase = fold(first);
  spec.phase_patterns = ["validate_per", "not_included"].map(key => compilePattern(phases[key], `phase_values.${key}`, "i"));
  const headings = spec.non_scenario_headings ?? ["Error Semantics", "Conventions"];
  if (!Array.isArray(headings) || !headings.every(value => nonEmpty(value) && visibleText(value))) throw new UsageError("non_scenario_headings must be a list of non-empty heading names");
  spec.non_scenario_headings = new Set(headings.map(normal));
  const inScope = spec.in_scope_phases ?? [first];
  if (!Array.isArray(inScope) || !inScope.every(nonEmpty)) throw new UsageError("in_scope_phases must be a list of non-empty phase labels");
  spec.in_scope_phases = new Set(inScope.map(normal));
  spec.shared_error = compilePattern(spec.shared_error_heading ?? "Error Semantics", "shared_error_heading", "i");
  spec.selection_link = compilePattern(spec.selection_link_pattern, "selection_link_pattern", "i");
  spec.selected_key = compilePattern(spec.selected_baseline_key_pattern, "selected_baseline_key_pattern", "i");
  spec.baseline_field ??= "code_baseline";
  if (!nonEmpty(spec.baseline_field)) throw new UsageError("baseline_field must be non-empty text");
}
export function pngName(pattern, values) {
  return pattern.replace(/{{|}}|{([^{}]*)}/g, (token, field) => {
    if (token === "{{" || token === "}}") return token[0];
    if (!Object.hasOwn(values, field)) throw new UsageError(`unsupported field ${repr(field)}, format specifier or conversion`);
    return values[field];
  });
}
function drawioSpec(spec) {
  requireKeys(spec, { palette: Array.isArray, square_shapes: Array.isArray, square_page_pattern: string });
  spec.compact_shapes ??= ["note", "umlFrame", "text"];
  spec.square_roles ??= ["entity", "grid-item"];
  spec.compact_roles ??= ["grid-item"];
  for (const key of ["palette", "square_shapes", "compact_shapes", "square_roles", "compact_roles"]) {
    if (!Array.isArray(spec[key]) || !spec[key].every(string)) throw new UsageError(`${key} must be a list of strings`);
  }
  spec.palette = new Set(spec.palette.map(fold));
  spec.square_pages = compilePattern(spec.square_page_pattern, "square_page_pattern", "i");
  spec.grid_pages = compilePattern(spec.grid_page_pattern ?? "business architecture|business grid", "grid_page_pattern", "i");
  spec.page_pattern = compilePattern(spec.page_name_pattern ?? String.raw`(?<number>[0-9]{2}) (?<title>\S(?:.*\S)?)`, "page_name_pattern");
  if (!["number", "title"].every(key => spec.page_pattern.source.includes(`(?<${key}>`))) throw new UsageError("page_name_pattern needs named number and title groups");
  spec.first_page ??= 1;
  spec.allow_unnumbered_single ??= true;
  if (!Number.isInteger(spec.first_page) || spec.first_page < 0) throw new UsageError("first_page must be a non-negative integer");
  if (typeof spec.allow_unnumbered_single !== "boolean") throw new UsageError("allow_unnumbered_single must be true or false");
  spec.png_name_pattern ??= "{name}.png";
  try {
    const pattern = spec.png_name_pattern;
    if (!nonEmpty(pattern)) throw new UsageError("expected non-empty text");
    if (/[\\/]/.test(pattern)) throw new UsageError("expected a file name without path separators");
    if (/[{}]/.test(pattern.replace(/{{|}}|{[^{}]*}/g, ""))) throw new UsageError("unmatched braces");
    if (extname(pngName(pattern, { name: "Sample", number: "01", title: "Sample" })).toLowerCase() !== ".png") throw new UsageError("expected a .png file name");
  } catch (error) { throw new UsageError(`png_name_pattern may use only {name}, {number} and {title}: ${error.message}`); }
}
function inferAppendixPrefix(pattern) {
  const prefix = /^\^?([\p{L}][\p{L}\p{N}]*)(?=$|[ :：]|\\s)/u.exec(pattern)?.[1];
  if (!prefix) return null;
  let depth = 0, group = false;
  for (const token of pattern.matchAll(/\\.|[\[\]()|]/g)) {
    const char = token[0];
    if (char === "[") group = true;
    if (char === "]") group = false;
    if (group) continue;
    if (char === "(") depth++;
    if (char === ")") depth--;
    if (char === "|" && depth === 0) return null;
  }
  return prefix;
}

export function loadSpec(file, kind) {
  const raw = readText(file, false);
  let spec;
  try { spec = JSON.parse(raw); } catch (error) { throw new UsageError(`Spec ${file} is not valid JSON: ${error.message}`); }
  if (kind === "doc") docSpec(spec);
  else if (kind === "drawio") drawioSpec(spec);
  else levelSpec(spec, kind);
  if (kind !== "drawio" && Object.hasOwn(spec, "appendix_pattern")) {
    spec.appendix = compilePattern(spec.appendix_pattern, "appendix_pattern");
    const prefix = Object.hasOwn(spec, "appendix_prefix") ? spec.appendix_prefix : inferAppendixPrefix(spec.appendix_pattern);
    if (!nonEmpty(prefix)) throw new UsageError("appendix_prefix must be a non-empty literal when appendix_pattern has no inferable prefix");
    spec.appendixPrefix = new RegExp(`^${escapeRegex(prefix.trim())}`, "i");
    spec.appendix_level ??= 2;
    if (!Number.isInteger(spec.appendix_level) || spec.appendix_level < 2 || spec.appendix_level > 6) {
      throw new UsageError("appendix_level must be an integer from 2 to 6");
    }
    if (!nonEmpty(spec.refactoring_heading ?? "Refactoring Analysis")) throw new UsageError("refactoring_heading must be non-empty text");
  }
  return spec;
}
