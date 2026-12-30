import { dirname, extname, join } from "node:path";
import { artifactStat, fold, readLines, repr, unquote, urlParts } from "../lib/findings.mjs";
import { FIELDS, frontMatter, frontMatterEnd } from "../lib/frontmatter.mjs";
import { appendixOutline } from "../lib/structure.mjs";
import { DEF_TARGET, HTML_TAG, REFERENCE_DEF, UNSUPPORTED_BLOCK, decodeEntities, headings, lineContent, lineText, linkTokens, markdownLines, markdownReferences, maskInlineCode, referenceDefinitions, slug, visibleText } from "../lib/markdown.mjs";

const PLACEHOLDER = /<[A-Za-z][^<>\n]*>/;
const IMAGE_SUFFIXES = new Set(["", ".md", ".markdown", ".png", ".jpg", ".jpeg", ".gif", ".svg", ".webp"]);
const ANCHOR_SUFFIXES = new Set([".md", ".markdown", ".htm", ".html"]);
function checkFields(fields, spec, emit) {
  for (const key of FIELDS) {
    const field = fields.get(key);
    if (!field || (key !== "code_baseline" && !field.value)) emit("ERROR", field?.line ?? 1, "doc-required-field", `Missing value for ${key}.`);
  }
  const level = fields.get("level");
  if (level?.value && !["L0", "L1", "L2"].includes(level.value)) emit("ERROR", level.line, "doc-level", "Expected L0, L1, or L2.");
  const dates = {};
  for (const key of ["created_at", "updated_at"]) {
    const field = fields.get(key);
    if (!field?.value) continue;
    const date = spec.dateReader(field.value);
    if (date === null) emit("ERROR", field.line, "doc-date", `${key} must be a valid date in ${spec.date_format} format.`);
    else dates[key] = date;
  }
  if (dates.updated_at < dates.created_at) emit("ERROR", fields.get("updated_at").line, "doc-date-order", "updated_at precedes created_at.");
  const baseline = fields.get("code_baseline");
  if (!baseline) return;
  if (!baseline.entries.size) {
    if (["pending", "tbd"].includes(fold(baseline.value)) || /^<[A-Za-z][^<>\n]*>$/.test(baseline.value)) {
      emit("WARN", baseline.line, "doc-baseline-sha", "Baseline is pending or a placeholder.");
    } else emit("ERROR", baseline.line, "doc-baseline", "Expected a non-empty repository-to-baseline mapping, or pending.");
  }
  for (const [repository, {value, line}] of baseline.entries) {
    const pin = value.lastIndexOf("@"), ref = value.slice(0, pin), sha = value.slice(pin + 1);
    if (PLACEHOLDER.test(repository) || PLACEHOLDER.test(value) || ["pending", "tbd"].includes(fold(value))) {
      emit("WARN", line, "doc-baseline-sha", `Placeholder baseline for ${repository}.`);
    } else if (pin === -1 || !ref.trim() || !sha.trim()) emit("ERROR", line, "doc-baseline", `Expected ref@sha for ${repository}.`);
    else if (!/^[a-f0-9]+$/i.test(sha)) emit("WARN", line, "doc-baseline-sha", `Non-hex commit for ${repository}.`);
  }
}
function anchors(file) {
  let lines = readLines(file);
  const names = new Set();
  if ([".md", ".markdown"].includes(extname(file).toLowerCase())) {
    const body = markdownLines(lines, (frontMatterEnd(lines) ?? -1) + 1);
    const {definitions} = referenceDefinitions(body);
    for (const [, , title] of headings(body, { containers: true })) {
      const name = slug(title, definitions);
      let candidate = name, sequence = 1;
      while (names.has(candidate)) candidate = `${name}-${sequence++}`;
      names.add(candidate);
    }
    lines = body.map(([, line]) => lineText(line));
  }
  const html = lines.map(maskInlineCode).join("\n").replace(/<!--[^]*?-->/g, "");
  for (const [, tag, attributes] of html.matchAll(/<([a-z][\w:-]*)(?=\s|\/?>)((?:"[^"]*"|'[^']*'|[^'"<>])*)>/gi)) {
    for (const [, key, double, single, bare] of attributes.matchAll(/(?:^|\s+)([^\s=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      const value = double ?? single ?? bare;
      if (value && (fold(key) === "id" || (fold(tag) === "a" && fold(key) === "name"))) names.add(decodeEntities(value));
    }
  }
  return { names, uncertain: lines.some(line => line.includes(UNSUPPORTED_BLOCK)) };
}
function checkLinks(file, body, draft, emit) {
  const cache = new Map();
  for (const [line, kind, raw] of markdownReferences(body)) {
    const image = kind === "image";
    let rule = image ? "doc-image" : "doc-link";
    if (!raw.trim()) { emit("ERROR", line, rule, `Empty ${kind} destination.`); continue; }
    try {
      const url = urlParts(raw);
      if (url.external || url.path.startsWith("/")) continue;
      const relative = unquote(url.path);
      const target = url.path ? `${dirname(file)}/${relative}`.replace(/\/+(?:\.\/+)*/g, "/").replace(/^\.\//, "").replace(/\/$/, "") || "/" : file;
      const info = artifactStat(target);
      if (!info || (image && !info.isFile())) {
        const pending = image || url.path.endsWith("/") || IMAGE_SUFFIXES.has(extname(target).toLowerCase());
        emit(draft && pending ? "WARN" : "ERROR", line, rule, `Missing local target ${repr(raw)}.`);
      } else if (url.fragment && !image) {
        const directory = info.isDirectory(), source = directory ? join(target, "README.md") : target;
        rule = "doc-anchor";
        if (directory && !artifactStat(source)?.isFile()) {
          emit(draft ? "WARN" : "ERROR", line, rule, `Directory has no README.md for anchor in ${repr(raw)}.`);
          continue;
        }
        if (!ANCHOR_SUFFIXES.has(extname(source).toLowerCase())) continue;
        if (!cache.has(source)) {
          try { cache.set(source, anchors(source)); } catch (error) {
            cache.set(source, null);
            emit("ERROR", 1, "doc-read", error.message, source);
          }
        }
        const index = cache.get(source);
        if (index && !index.names.has(unquote(url.fragment))) {
          if (index.uncertain) emit("WARN", line, "unsupported-markdown", `Anchor in ${repr(raw)} may be in skipped Markdown. Review the destination manually.`);
          else emit("ERROR", line, rule, `Unresolved anchor in ${repr(raw)}.`);
        }
      }
    } catch (error) { emit("ERROR", line, rule, `Cannot resolve ${repr(raw)}: ${error.message}.`); }
  }
}
function isDraftMarker(line, override) {
  if (override) return override.exec(line)?.index === 0;
  let text = line.trimStart();
  const quoted = text.startsWith(">");
  if (quoted) text = text.slice(1).trimStart();
  const emphasized = /^(?:\*\*|__|\*|_)(?![*_])\s*draft\b/i.test(text);
  text = text.replace(/(?<![*_])(\*\*|__|\*|_)(?![*_])([^\r\n]+?)\1(?![*_])/g, "$2");
  const status = /^status\s*:/i.exec(text);
  if (status) text = text.slice(status[0].length).trimStart();
  if (!/^draft\b/i.test(text)) return false;
  const suffix = text.slice(5);
  const tail = suffix.trimStart();
  if (!tail) return true;
  if (tail.startsWith(":")) return quoted || emphasized || Boolean(status);
  if (/^[.,;(—–]/.test(tail)) return true;
  return suffix !== tail && /^-(?:\s|$)/.test(tail);
}

function checkBody(body, spec, definitions, level, emit) {
  const items = headings(body);
  let mainLines = null;
  if (spec.appendix && ["L0", "L1", "L2"].includes(level)) {
    const outline = items.map(([line, depth, title]) => ({ index: line - 1, depth, title, visible: visibleText(title, {definitions}) }));
    const report = level === "L2" ? (severity, line, rule, message) => emit(severity, line, `l2-${rule}`, message) : undefined;
    const {main, afterAppendix} = appendixOutline(outline, spec, report);
    if (report) {
      const refactoring = fold(visibleText(spec.refactoring_heading ?? "Refactoring Analysis"));
      let seenRefactoring = false;
      for (const heading of main.filter(heading => heading.depth === 2)) {
        if (seenRefactoring && !afterAppendix.has(heading.index)) report("ERROR", heading.index + 1, "refactoring-last",
          "Refactoring Analysis must be the last main section.");
        if (fold(heading.visible) === refactoring) seenRefactoring = true;
      }
    }
    mainLines = new Set(main.map(({index}) => index + 1));
  }
  const names = new Map();
  const risk = fold(visibleText(spec.risks)), limitations = fold(visibleText(spec.limitations));
  const confirmations = fold(visibleText(spec.confirmations));
  const bodyText = new Map(body.map(([number, line]) => [number, lineText(line).trim()]));
  let riskDepth = null, found = false;
  for (const [index, [line, depth, title]] of items.entries()) {
    if (!mainLines || mainLines.has(line)) {
      const name = fold(visibleText(title, {definitions}));
      if (riskDepth !== null && depth <= riskDepth) riskDepth = null;
      if (name === risk) riskDepth = depth;
      if (name === confirmations) {
        found = true;
        if (riskDepth === null || depth !== riskDepth + 1 || names.get(depth) !== limitations) {
          emit("ERROR", line, "doc-confirmations-position", `Place ${title} immediately after ${spec.limitations} inside ${spec.risks}.`);
        }
      }
      for (const key of names.keys()) if (key >= depth) names.delete(key);
      names.set(depth, name);
    }
    const next = items[index + 1];
    if (next && next[1] <= depth) {
      let empty = true;
      for (let n = line + 1; n < next[0]; n++) {
        const text = bodyText.get(n);
        if (text && !/^[=-]+$/.test(text)) { empty = false; break; }
      }
      if (empty) emit("WARN", line, "doc-empty-section", `Empty section ${repr(title)}.`);
    }
  }
  const first = items.find(([, depth]) => depth === 2)?.[0] ?? Infinity;
  const marker = body.find(([line, text]) => line < first && isDraftMarker(lineText(text), spec.draft_marker))?.[0];
  if (marker !== undefined && !found) {
    if (body.some(([, text]) => lineText(text).includes(UNSUPPORTED_BLOCK))) emit("WARN", marker, "unsupported-markdown", "Check draft confirmations in skipped Markdown.");
    else emit("ERROR", marker, "doc-draft-confirmations", `Draft requires ${spec.confirmations}.`);
  }
}
function checkPlaceholder(line, index, strict, emit, definition = false) {
  line = maskInlineCode(lineContent(line)).replace(HTML_TAG, "");
  const reference = definition ? REFERENCE_DEF.exec(line) : null;
  if (reference?.[2].trimStart().startsWith("<") && DEF_TARGET.test(reference[2].trim())) line = line.slice(0, line.length - reference[2].length);
  for (const [start, end, , label] of [...linkTokens(line)].reverse()) line = line.slice(0, start) + label + line.slice(end);
  line = line.replace(/<(?:(?:https?|ftp|mailto|file|tel|ssh|git):|[a-z][a-z0-9+.-]*:\/\/|[^<>\s@:]+@)[^<>\s]+>/gi, "");
  if (PLACEHOLDER.test(line) || /\bTODO\b/.test(line)) emit(strict ? "ERROR" : "WARN", index, "doc-placeholder", "Unfilled placeholder or TODO.");
}
export function checkDoc(file, spec, flags, findings) {
  const emit = findings.forFile(file), names = spec.front_matter_fields;
  const lines = readLines(file);
  const warn = (line, message) => emit("WARN", line, "unsupported-markdown", message);
  const optionalFrontMatter = flags.level === "L2" && !/^---[ \t]*$/.test(lines[0] ?? "");
  const {fields, start} = optionalFrontMatter ? { fields: new Map(), start: 0 }
    : frontMatter(lines, (line, message) => emit("ERROR", line, "doc-front-matter", message),
      new Set(Object.values(names)), names.code_baseline, warn);
  const normalized = new Map(Object.entries(names).filter(([, name]) => fields.has(name)).map(([key, name]) => [key, fields.get(name)]));
  if (start) {
    if (flags.level) normalized.set("level", { ...normalized.get("level"), value: flags.level });
    checkFields(normalized, spec, emit);
  }
  const body = markdownLines(lines, start, warn);
  const {definitions, uses} = referenceDefinitions(body), used = new Set(uses.map(([line]) => line));
  checkLinks(file, body, flags.draft, emit);
  checkBody(body, spec, definitions, flags.level ?? normalized.get("level")?.value, emit);
  const metadata = new Set();
  for (const {line, entries} of fields.values()) {
    metadata.add(line);
    for (const entry of entries.values()) metadata.add(entry.line);
  }
  for (const index of [...metadata].sort((a, b) => a - b)) checkPlaceholder(lines[index - 1], index, flags.strict, emit);
  for (const [index, line] of body) {
    if (used.has(index)) checkPlaceholder(line, index, flags.strict, emit);
    else if (REFERENCE_DEF.test(lineContent(line))) checkPlaceholder(line, index, flags.strict, emit, true);
  }
}
