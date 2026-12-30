import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, basename, join, resolve } from "node:path";
import { TextDecoder } from "node:util";

export class UsageError extends Error {}

export class Findings {
  items = [];
  add(severity, file, line, rule, message) {
    this.items.push({ severity, file, line, rule, message: String(message).replace(/[\r\n]+/g, " ") });
  }
  forFile(file, prefix = "") {
    return (severity, line, rule, message, source = file) => {
      const id = prefix && rule !== "unsupported-markdown" ? `${prefix}-${rule}` : rule;
      this.add(severity, source, line, id, message);
    };
  }
  get errors() { return this.items.filter(item => item.severity === "ERROR").length; }
  get warnings() { return this.items.length - this.errors; }
  get exitCode() { return this.errors ? 1 : 0; }
  format(json = false) {
    if (json) return JSON.stringify({ findings: this.items, summary: { errors: this.errors, warnings: this.warnings }, exitCode: this.exitCode });
    const lines = this.items.map(({severity, file, line, rule, message}) => `${severity} ${file}:${line} ${rule} ${message}`);
    lines.push(`Summary: ${this.errors} ERROR, ${this.warnings} WARN`);
    return lines.join("\n");
  }
}

export const repr = text => JSON.stringify(text);
export const fold = text => text.toLowerCase().replaceAll("ß", "ss").replaceAll("ς", "σ");
export const escapeRegex = text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export const enumerate = (lines, start = 1) => lines.map((line, index) => [start + index, line]);
export function readText(file, stripBOM = true) {
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: !stripBOM }).decode(readFileSync(file));
}
export function splitLines(text) {
  const parts = text.split(/\r\n|[\n\r\v\f\x1c-\x1e\x85\u2028\u2029]/u);
  if (parts.at(-1) === "") parts.pop();
  return parts;
}
export const readLines = file => splitLines(readText(file));
export function artifactStat(file) {
  try { return statSync(file); } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}
export function canonicalPath(file) {
  const path = resolve(file);
  try { return realpathSync.native(path); } catch (error) {
    const parent = dirname(path);
    if (error.code !== "ENOENT" || parent === path) throw error;
    return join(canonicalPath(parent), basename(path));
  }
}
export function unquote(text) {
  return text.replace(/(?:%[a-f0-9]{2})+/gi, part => Buffer.from(part.replaceAll("%", ""), "hex").toString("utf8"));
}
export function urlParts(raw) {
  const text = raw.trimStart().replace(/[\t\r\n]/g, "");
  const index = text.indexOf("#");
  const destination = index === -1 ? text : text.slice(0, index);
  return { external: /^[a-z][a-z0-9+.-]*:/i.test(destination) || destination.startsWith("//"),
    path: destination.split("?", 1)[0], fragment: index === -1 ? "" : text.slice(index + 1) };
}
