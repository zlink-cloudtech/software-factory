import { fold, repr } from "./findings.mjs";
const DELIMITER = /^---[ \t]*$/;
const FIELD = /^("(?:\\.|[^"\\])*"|'(?:[^']|'')*'|[^:\s]+(?: [^:]+)?):(?:[ \t]+(.*)|[ \t]*)$/;
const FLOW_TOKEN = /"(?:\\.|[^"\\])*"|'(?:[^']|'')*'|(?:^|\s)#.*$|[\[\]{}]/g;
export const FIELDS = ["level", "version", "created_at", "author", "updated_at", "maintainer", "code_baseline"];
export function frontMatterEnd(lines) {
  if (DELIMITER.test(lines[0] ?? "")) {
    const end = lines.findIndex((line, index) => index > 0 && DELIMITER.test(line));
    if (end !== -1) return end;
  }
  return null;
}
function scalar(raw) {
  raw = raw.trim();
  if (raw.startsWith('"') || raw.startsWith("'")) {
    const double = raw[0] === '"';
    const match = double ? /^"(?:\\.|[^"\\])*"/.exec(raw) : /^'((?:[^']|'')*)'/.exec(raw);
    if (!match) throw new Error("Unterminated quoted scalar");
    const trailing = raw.slice(match[0].length).trim();
    if (trailing && !trailing.startsWith("#")) throw new Error("Unexpected text after quoted scalar");
    return double ? JSON.parse(match[0]) : match[1].replaceAll("''", "'");
  }
  const value = raw.split(/(?:^|\s)#/, 1)[0].trim();
  if (fold(value) === "null" || value === "~") return "";
  if (/^[\[{}|>&*!]|^[-?] /.test(value) || value.includes(": ")) throw new Error("Expected a single-line scalar");
  return value;
}
function scanFlow(text, stack) {
  for (const [token] of text.matchAll(FLOW_TOKEN)) {
    if (token === "[" || token === "{") stack.push(token === "[" ? "]" : "}");
    else if ((token === "]" || token === "}") && stack.pop() !== token) throw new Error("Mismatched flow collection delimiter");
  }
}
export function frontMatter(lines, report, knownFields, baselineKey, warn = () => {}) {
  if (!DELIMITER.test(lines[0] ?? "")) {
    report(1, "Expected opening front matter delimiter.");
    return { fields: new Map(), start: 0 };
  }
  const end = frontMatterEnd(lines);
  if (end === null) {
    report(1, "Expected closing front matter delimiter.");
    return { fields: new Map(), start: lines.length };
  }
  const fields = new Map(), parents = [], flow = [];
  let activeKey = null, baselineIndent = null, blockIndent = null, flowLine = 0, flowIndent = 0;
  for (let i = 1; i < end; i++) {
    const line = lines[i], number = i + 1, text = line.trimStart();
    if (!text || text.startsWith("#")) continue;
    const indent = line.length - text.length;
    if (blockIndent !== null && indent > blockIndent) continue;
    blockIndent = null;
    if (flow.length) {
      if (indent > flowIndent || /^[\]}]/.test(text)) {
        try { scanFlow(text, flow); } catch (error) { report(number, error.message); flow.length = 0; }
        continue;
      }
      report(flowLine, "Unclosed flow collection.");
      flow.length = 0;
    }
    try {
      if (line.slice(0, indent).includes("\t")) throw new Error("Tabs are not valid front matter indentation");
      let dedented = false;
      while (parents.length && indent < parents.at(-1)[0]) { parents.pop(); dedented = true; }
      if (indent && (!parents.length || (indent > parents.at(-1)[0] && (dedented || !parents.at(-1)[1])))) throw new Error("Invalid front matter indentation");
      if (indent === parents.at(-1)?.[0]) parents.pop();
      const sequence = text === "-" || text.startsWith("- ");
      const pair = sequence ? text.slice(1).trimStart() : text;
      const match = FIELD.exec(pair);
      if (!match && !sequence) throw new Error("Expected a key followed by a colon");
      const key = match ? scalar(match[1]) : null;
      const raw = match ? match[2] ?? "" : pair;
      const valueText = raw.trim();
      const literal = /^[|>]/.test(valueText);
      parents.push([indent, !valueText || valueText.startsWith("#") || literal || Boolean(sequence && match)]);
      if (!indent && !sequence) { activeKey = key; baselineIndent = null; }
      if (/^[\[{]/.test(valueText)) {
        flowLine = number;
        flowIndent = indent;
        scanFlow(valueText, flow);
      } else if (literal) {
        blockIndent = indent;
      }
      if (!indent && !sequence && knownFields.has(key)) {
        if (fields.has(key)) throw new Error(`Duplicate field ${repr(key)}`);
        const empty = key === baselineKey && /^(?:\{\s*\}|\[\s*\])\s*(?:#.*)?$/.test(valueText);
        let value;
        if (key === baselineKey && valueText.startsWith("{") && !empty && !flow.length) {
          warn(number, "Flow-style code_baseline skipped; use a block mapping to check the pins.");
          value = "pending";
        } else {
          value = empty ? "{}" : scalar(raw);
        }
        fields.set(key, { value, line: number, entries: new Map() });
      } else if (knownFields.has(activeKey)) {
        const baseline = fields.get(activeKey);
        if (activeKey !== baselineKey || !baseline || baseline.value || sequence || !match) throw new Error(`Expected a mapping under ${repr(activeKey)}`);
        if (baselineIndent !== null && indent !== baselineIndent) throw new Error(`Inconsistent indentation under ${repr(baselineKey)}`);
        baselineIndent = indent;
        if (baseline.entries.has(key)) throw new Error(`Duplicate baseline key ${repr(key)}`);
        baseline.entries.set(key, { value: scalar(raw), line: number });
      } else if (/^["']/.test(valueText)) {
        scalar(raw);
      }
    } catch (error) {
      report(number, error.message);
    }
  }
  if (flow.length) report(flowLine, "Unclosed flow collection.");
  return { fields, start: end + 1 };
}
