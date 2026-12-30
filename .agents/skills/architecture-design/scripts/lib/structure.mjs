import { enumerate, fold, readLines, repr } from "./findings.mjs";
import { frontMatter } from "./frontmatter.mjs";
import { containsUnsupported, headings, lineText, markdownLines, markdownReferences, matchingTables, namedRows, referenceDefinitions, visibleText } from "./markdown.mjs";
import { fullMatch } from "./spec.mjs";

function tree(body, definitions) {
  const entries = [], stack = [];
  for (const [line, depth, title] of headings(enumerate(body))) {
    const index = line - 1;
    while (stack.length && stack.at(-1).depth >= depth) stack.pop().end = index;
    const heading = { index, depth, title, visible: visibleText(title, { definitions }), parent: stack.at(-1)?.index ?? null, end: body.length };
    stack.push(heading);
    entries.push(heading);
  }
  return entries;
}
export function sectionLines(body, section) {
  return body.slice(section.index + 1, section.end);
}
export const imageIn = (section, line) => section.index + 1 < line && line <= section.end;
export function appendixOutline(headings, spec, emit = () => {}) {
  const afterAppendix = new Set();
  if (!spec.appendix) return { main: headings, afterAppendix };
  const main = [], boundaries = [];
  const depth = spec.appendix_level;
  let inAppendix = false;
  for (const heading of headings) {
    if (inAppendix && heading.depth > depth) continue;
    inAppendix = false;
    const matches = fullMatch(spec.appendix, heading.visible);
    if (matches || spec.appendixPrefix.test(heading.visible)) {
      boundaries.push(heading.index);
      inAppendix = heading.depth === depth && Boolean(matches);
      if (!inAppendix) emit("ERROR", heading.index + 1, "appendix-heading",
        `Appendix heading ${repr(heading.title)} must use level ${depth} and match ${repr(spec.appendix_pattern)}.`);
      continue;
    }
    if (boundaries.length && heading.depth <= depth && heading.depth >= 2) {
      afterAppendix.add(heading.index);
      emit("ERROR", heading.index + 1, "appendix-order", `Main section ${repr(heading.title)} must precede the appendices.`);
    }
    main.push(heading);
  }
  let boundary = 0;
  for (const heading of main) {
    while (boundaries[boundary] < heading.index) boundary++;
    if (boundaries[boundary] < heading.end) heading.end = boundaries[boundary];
  }
  return { main, afterAppendix };
}

function checkHeadings(headings, spec, emit, partial, uncertain, afterAppendix) {
  const titles = headings.filter(heading => heading.depth === 1);
  if (titles.length !== 1 || headings[0] !== titles[0] || !fullMatch(spec.title, titles[0].visible)) {
    const actual = titles.map(heading => repr(heading.title)).join(", ") || "none";
    if (titles.length || !uncertain) emit("ERROR", (titles[0]?.index ?? 0) + 1, "title",
      `Expected exactly one document title matching ${repr(spec.title_pattern)}; found ${actual}.`);
  }
  const found = new Map(), recognized = new Set();
  let previous = -1;
  for (const rule of spec.sections) {
    const parent = rule.parent ? found.get(rule.parent) : titles[0];
    const candidates = headings.filter(heading => fullMatch(rule.match, heading.visible));
    const matches = candidates.filter(heading => heading.depth === rule.depth && heading.parent === (parent?.index ?? null) && (parent || !rule.parent));
    const first = matches[0] ?? candidates[0];
    for (const duplicate of candidates.filter(candidate => candidate !== first)) {
      emit("ERROR", duplicate.index + 1, "duplicate-heading", `Duplicate fixed heading ${repr(duplicate.title)}; first retained at line ${first.index + 1}.`);
    }
    if (!matches.length) {
      for (const candidate of candidates) emit("ERROR", candidate.index + 1, "heading-level",
        `Expected ${repr(candidate.title)} at depth ${rule.depth} under its specified parent.`);
      if (!candidates.length && rule.required !== false && !partial && !uncertain) {
        emit("ERROR", (parent?.index ?? 0) + 1, "required-heading", `Missing heading ${repr(rule.heading ?? rule.pattern)}.`);
      }
      continue;
    }
    found.set(rule.id, first);
    for (const match of matches) recognized.add(match.index);
    if (first.index <= previous) emit("ERROR", first.index + 1, "heading-order", `Heading ${repr(first.title)} is out of order.`);
    previous = Math.max(previous, first.index);
  }
  const refactoring = found.get("refactoring");
  for (const heading of headings) {
    if (heading.depth !== 2) continue;
    if (refactoring && heading.index > refactoring.index && !afterAppendix.has(heading.index)) emit("ERROR", heading.index + 1, "refactoring-last", "Refactoring Analysis must be the last main section.");
    if (!recognized.has(heading.index)) emit("WARN", heading.index + 1, "unknown-section", `Unexpected main section ${repr(heading.title)}.`);
  }
  return found;
}
function checkRequirements({ body, found, spec, images, definitions, emit }) {
  for (const [key, rule] of spec.sections_by_id) {
    const section = found.get(key);
    if (!section) continue;
    const lines = sectionLines(body, section);
    if (containsUnsupported(lines)) continue;
    if (rule.require_image && !images.some(([line]) => imageIn(section, line))) {
      emit("ERROR", section.index + 1, `${key}-image`, `Section ${repr(section.title)} needs an image reference.`);
    }
    const required = rule.require_table;
    if (!required) continue;
    const tables = Array.from(matchingTables(lines, required.columns, definitions));
    if (!tables.length) {
      emit("ERROR", section.index + 1, `${key}-table`, `Expected table with columns: ${required.columns.join(", ")}.`);
      continue;
    }
    const name = key === "flows" ? spec.scenario_table_roles.scenario : required.columns[0];
    const count = tables.reduce((total, table) => total + namedRows(table, name), 0);
    if (count < required.min_rows) emit("ERROR", section.index + 1, `${key}-table`,
      `Table needs at least ${required.min_rows} named data row(s); found ${count}.`);
    const condition = rule.require_section_if_marker;
    if (!condition || found.has(condition.section)) continue;
    const marker = fold(visibleText(condition.marker));
    const column = fold(visibleText(condition.column));
    const target = spec.sections_by_id.get(condition.section);
    for (const [headers, rows] of tables) {
      const index = headers.indexOf(column);
      for (const [offset, cells] of rows) {
        if (fold(cells[index]).includes(marker)) emit("ERROR", section.index + offset + 2, "required-section-for-marker",
          `${repr(condition.marker)} requires section ${repr(target.heading ?? target.pattern)}.`);
      }
    }
  }
}
export function checkStructure(file, level, spec, flags, emit, extra = () => {}) {
  const lines = readLines(file);
  const levelKey = spec.level_field ?? "level", baseline = spec.baseline_field ?? "code_baseline";
  const warn = (line, message) => emit("WARN", line, "unsupported-markdown", message);
  const {fields, start} = frontMatter(lines, (line, message) => emit("ERROR", line, "front-matter", message), new Set([levelKey, baseline]), baseline, warn);
  const numbered = markdownLines(lines, start, warn);
  const body = Array(start).fill("").concat(numbered.map(([, line]) => line));
  const declared = fields.get(levelKey);
  if (declared?.value !== level) emit("ERROR", declared?.line ?? 1, "level", `Expected ${levelKey}: ${level} in front matter.`);
  const {definitions} = referenceDefinitions(numbered);
  const {main: headings, afterAppendix} = appendixOutline(tree(body, definitions), spec, emit);
  const found = checkHeadings(headings, spec, emit, flags.partial, containsUnsupported(body), afterAppendix);
  const targets = [...markdownReferences(enumerate(body), { withLabels: true })];
  const images = targets.filter(([, kind, target]) => kind === "image" && target).map(([line, , target]) => [line, target]);
  const context = { fields, body, headings, found, spec, targets, images, definitions, emit, partial: flags.partial };
  if (!flags.partial) checkRequirements(context);
  extra(context);
}
