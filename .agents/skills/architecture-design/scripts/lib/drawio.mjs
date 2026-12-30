import { inflateRawSync } from "node:zlib";
import { TextDecoder } from "node:util";
import { unquote } from "./findings.mjs";

const XML_NAMES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const XML_NAME = String.raw`[\p{L}_:][\p{L}\p{N}\p{M}_.:\u00b7-]*`;
const OPEN = new RegExp(`^<(${XML_NAME})([\\s\\S]*)>$`, "u");
const CLOSE = new RegExp(`^</(${XML_NAME})[ \\t\\n]*>$`, "u");
const ATTRIBUTE = new RegExp(String.raw`^[ \t\n]+(${XML_NAME})[ \t\n]*=[ \t\n]*(?:"([^"]*)"|'([^']*)')`, "u");
const INSTRUCTION = new RegExp(`^<\\?(${XML_NAME})(?:[ \\t\\n]+[\\s\\S]*?)?\\?>$`, "u");
const DECLARATION = /^<\?xml[ \t\n]+version[ \t\n]*=[ \t\n]*(?:"1\.[0-9]+"|'1\.[0-9]+')(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(?:"[A-Za-z][A-Za-z0-9._-]*"|'[A-Za-z][A-Za-z0-9._-]*'))?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\n]*\?>$/;
const INVALID_CHAR = /[^\x09\x0a\x0d\x20-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;

export class XMLError extends Error {
  constructor(line, column, message) {
    super(`Invalid XML at ${line}:${column}: ${message}`);
    this.line = line;
    this.column = column;
  }
}
function xmlText(data) {
  if (typeof data === "string") return data;
  const prefix = data.subarray(0, 256).toString("latin1");
  if (/encoding\s*=\s*["'](?:iso-8859-1|latin1)["']/i.test(prefix)) return data.toString("latin1");
  return new TextDecoder("utf-8", { fatal: true }).decode(data);
}
function xmlValue(value, fail, attribute = false) {
  const invalid = (attribute ? /</ : /\]\]>/).exec(value);
  if (invalid) fail(invalid.index, attribute ? "Unescaped < in attribute" : "Unexpected ]]> in character data");
  let result = "", end = 0;
  for (let start = value.indexOf("&"); start !== -1; start = value.indexOf("&", end)) {
    const entity = /^&([A-Za-z][A-Za-z0-9]*|#[0-9]+|#x[0-9a-fA-F]+);/.exec(value.slice(start));
    if (!entity) fail(start, "Malformed entity reference");
    const name = entity[1];
    let decoded;
    if (name.startsWith("#")) {
      const number = name[1] === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1));
      if (!Number.isInteger(number) || number <= 0 || number > 0x10ffff) fail(start, "Invalid numeric entity");
      decoded = String.fromCodePoint(number);
      if (INVALID_CHAR.test(decoded)) fail(start, "Invalid numeric entity");
    } else {
      if (!Object.hasOwn(XML_NAMES, name)) fail(start, `Unknown XML entity &${name};`);
      decoded = XML_NAMES[name];
    }
    result += value.slice(end, start) + decoded;
    end = start + entity[0].length;
  }
  return result + value.slice(end);
}
export function readXML(data) {
  const text = xmlText(data).replace(/^\ufeff/, "").replace(/\r\n?/g, "\n");
  const tokens = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>|<!DOCTYPE\s+[^>]*>|<(?:"[^"]*"|'[^']*'|[^<>'"])*>|[^<]+|</g;
  const stack = [];
  let root, line = 1, column = 1, doctype = false;
  for (const match of text.matchAll(tokens)) {
    const [token] = match;
    const startLine = line, startColumn = column;
    function fail(offset, message) {
      const parts = token.slice(0, offset).split("\n");
      const prefix = parts.length === 1 ? startColumn : 1;
      throw new XMLError(startLine + parts.length - 1, prefix + [...parts.at(-1)].length, message);
    }
    const pieces = token.split("\n");
    line += pieces.length - 1;
    column = (pieces.length === 1 ? column : 1) + [...pieces.at(-1)].length;
    const invalid = INVALID_CHAR.exec(token);
    if (invalid) fail(invalid.index, "Invalid XML character");
    if (token.startsWith("<!--")) {
      const nested = /--|-$/.exec(token.slice(4, -3));
      if (nested) fail(nested.index + 4, "Invalid XML comment");
      continue;
    }
    if (token.startsWith("<?")) {
      const target = INSTRUCTION.exec(token)?.[1];
      if (!target) fail(0, "Invalid XML processing instruction");
      if (/^xml$/i.test(target)) {
        if (target !== "xml" || match.index !== 0) fail(0, "Misplaced XML declaration");
        if (!DECLARATION.test(token)) fail(5, "Expected XML version, then optional encoding and standalone");
      }
      continue;
    }
    if (token.startsWith("<!DOCTYPE")) {
      if (root || doctype) fail(0, "Misplaced document type declaration");
      doctype = true;
      continue;
    }
    const top = stack.at(-1);
    if (token.startsWith("<![CDATA[")) {
      if (!top) fail(0, "CDATA outside the root element");
      top.text += token.slice(9, -3);
    } else if (token.startsWith("</")) {
      const name = CLOSE.exec(token)?.[1];
      if (!top || top.name !== name) fail(0, "Mismatched closing tag");
      stack.pop();
    } else if (token.startsWith("<")) {
      const open = OPEN.exec(token);
      if (!open) fail(0, "Invalid opening tag");
      const [, name, rest] = open;
      const attrs = Object.create(null);
      const node = { name, attrs, children: [], text: "", line: startLine, parent: top };
      const selfClosing = token.endsWith("/>");
      let tail = selfClosing ? rest.slice(0, -1) : rest;
      let offset = name.length + 1;
      while (tail.trim()) {
        const attribute = ATTRIBUTE.exec(tail);
        if (!attribute || Object.hasOwn(attrs, attribute[1])) fail(offset, "Invalid or duplicate XML attribute");
        const value = attribute[2] ?? attribute[3];
        const start = offset + attribute[0].length - value.length - 1;
        attrs[attribute[1]] = xmlValue(value.replace(/[\t\n]/g, " "), (index, message) => fail(start + index, message), true);
        tail = tail.slice(attribute[0].length);
        offset += attribute[0].length;
      }
      if (top) top.children.push(node);
      else {
        if (root) fail(0, "Unexpected second root element");
        root = node;
      }
      if (!selfClosing) stack.push(node);
    } else if (top) {
      top.text += xmlValue(token, fail);
    } else if (token.trim()) {
      fail(0, "Text outside the root element");
    }
  }
  if (!root || stack.length) throw new XMLError(line, column, "Incomplete XML document");
  return root;
}

export function* descendants(node, name) {
  if (node.name === name) yield node;
  for (const child of node.children) yield* descendants(child, name);
}
export function pageModel(page) {
  if (page.name === "mxGraphModel") return { model: page, line: node => node.line };
  const direct = page.children.find(node => node.name === "mxGraphModel");
  if (direct) return { model: direct, line: node => node.line };
  let payload = page.text.trim();
  if (!payload) throw new Error("Missing page model");
  if (!payload.startsWith("<")) {
    const value = payload.replace(/\s/g, "");
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) throw new Error("Invalid base64 page data");
    const bytes = inflateRawSync(Buffer.from(value, "base64"), { maxOutputLength: 64 * 1024 * 1024 });
    payload = unquote(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  }
  return { model: readXML(payload), line: () => page.line };
}
export function cellStyle(cell) {
  const styles = Object.create(null);
  for (const token of (cell.attrs.style ?? "").split(";")) {
    if (!token) continue;
    const index = token.indexOf("=");
    const key = index === -1 ? token : token.slice(0, index);
    if (key) styles[key] = index === -1 ? "1" : token.slice(index + 1);
  }
  return styles;
}
