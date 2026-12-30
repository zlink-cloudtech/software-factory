import { readFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { artifactStat, canonicalPath, fold, readLines, repr, unquote, urlParts } from "../lib/findings.mjs";
import { frontMatterEnd } from "../lib/frontmatter.mjs";
import { lineText, markdownLines, markdownReferences, UNSUPPORTED_BLOCK } from "../lib/markdown.mjs";
import { fullMatch, pngName } from "../lib/spec.mjs";
import { cellStyle, descendants, pageModel, readXML, XMLError } from "../lib/drawio.mjs";

const DEFAULT_COLOURS = new Set(["none", "default", "inherit", "swimlane", "indicated"]);
const WHITE = new Set(["#ffffff", "#fff", "white"]);
function checkStyles(name, model, line, spec, emit) {
  const cells = [...descendants(model, "mxCell")];
  const labels = new Set(cells.filter(cell => cellStyle(cell).edgeLabel === "1").map(cell => cell.attrs.parent));
  const allowSquare = spec.square_pages.test(name), grid = spec.grid_pages.test(name);
  for (const cell of cells) {
    const wrapper = ["object", "UserObject"].includes(cell.parent?.name) ? cell.parent.attrs : {};
    const style = cellStyle(cell), { vertex, edge, id, value } = cell.attrs;
    const edgeLabel = style.edgeLabel === "1";
    if (!(vertex === "1" || edge === "1" || edgeLabel)) continue;
    const cellId = id || wrapper.id || "?";
    const location = `Page ${repr(name)}, cell ${cellId}`;
    const warn = (rule, message) => emit("WARN", line(cell), rule, `${location}: ${message}`);
    if (edgeLabel || (edge === "1" && (value || wrapper.label || "").trim() && !labels.has(cellId))) {
      if (style.fontSize !== "10") warn("diagram-edge-font", "expected edge label fontSize 10.");
      if (!WHITE.has(fold(style.labelBackgroundColor ?? ""))) warn("diagram-label-background", "expected white label background.");
    } else if (vertex === "1" && !("group" in style)) {
      const frame = style.dashed === "1" && style.fillColor === "none";
      const common = frame || (grid && style.rounded === "0");
      const fits = shapes => shapes.some(shape => shape === style.shape || shape in style);
      const compact = common || spec.compact_roles.includes(style.role) || fits(spec.compact_shapes);
      const exempt = common || spec.square_roles.includes(style.role) || fits(spec.square_shapes);
      if (!compact && style.fontSize !== "11") warn("diagram-node-font", "expected node fontSize 11.");
      if (style.rounded !== "1" && !exempt && !allowSquare) warn("diagram-node-shape", "expected rounded node unless a shape exception applies.");
    }
    for (const key of ["fillColor", "strokeColor"]) {
      let colour = fold(style[key] ?? "");
      if (/^#[a-f0-9]{3}$/.test(colour)) colour = "#" + [...colour.slice(1)].map(char => char.repeat(2)).join("");
      if (colour && !DEFAULT_COLOURS.has(colour) && !spec.palette.has(colour)) warn("diagram-palette", `${key} ${colour} is outside the default palette.`);
    }
  }
}
function diagramPages(source, images, spec, emit) {
  const data = readFileSync(source);
  let root;
  try { root = readXML(data); } catch (error) {
    if (error instanceof XMLError) emit("ERROR", error.line, "diagram-xml", error.message);
    else emit("ERROR", 1, "diagram-read", error.message);
    return null;
  }
  const pages = root.name === "mxGraphModel" ? [root] : root.children.filter(child => child.name === "diagram");
  if (!pages.length) { emit("ERROR", root.line, "diagram-xml", "No draw.io pages found."); return null; }
  const expected = new Map(), names = new Set(), numbers = new Set(), numbered = [];
  for (const [index, page] of pages.entries()) {
    const line = page.line;
    const name = page.name === "mxGraphModel" ? basename(source, extname(source)) : page.attrs.name ?? "";
    const match = fullMatch(spec.page_pattern, name)?.groups;
    const digits = match?.number ?? "";
    const simple = spec.allow_unnumbered_single && pages.length === 1 && name.trim();
    if ((!digits && !simple) || /[\/\\\r\n\t]/.test(name)) {
      emit("ERROR", line, "diagram-page-name", `Invalid page name ${repr(name)}; expected NN Name.`);
    } else {
      const number = /^[0-9]+$/.test(digits) ? Number(digits) : null;
      if (digits && number === null && !simple) emit("ERROR", line, "diagram-page-name", `Invalid page number in ${repr(name)}.`);
      const filename = pngName(spec.png_name_pattern, { name: name.replaceAll(" ", "-"), number: digits, title: (match?.title || name).replaceAll(" ", "-") });
      if (names.has(name) || numbers.has(number)) emit("ERROR", line, "diagram-page-duplicate", `Duplicate page name or number for ${repr(name)}.`);
      names.add(name);
      if (number !== null) { numbers.add(number); numbered.push([number, line]); }
      const destination = join(images, filename);
      try {
        const path = canonicalPath(destination), info = artifactStat(path);
        if (expected.has(path) && expected.get(path).name !== name) emit("ERROR", line, "diagram-page-duplicate", `Duplicate export ${path}.`);
        if (!expected.has(path)) expected.set(path, { index: number ?? index + 1, line, name });
        if (!info?.isFile()) emit("ERROR", line, "diagram-png", `Missing export ${path}.`);
      } catch (error) { emit("ERROR", line, "diagram-png", `Cannot resolve export ${destination}: ${error.message}.`); }
    }
    try {
      const result = pageModel(page);
      if (result.model.name !== "mxGraphModel" || !result.model.children.some(child => child.name === "root")) throw new Error("Expected mxGraphModel with a root");
      checkStyles(name, result.model, result.line, spec, emit);
    } catch (error) { emit("ERROR", line, "diagram-page-data", `Cannot decode ${repr(name)}: ${error.message}.`); }
  }
  if (numbered.length) {
    const order = numbered.map(([number]) => number), sorted = [...order].sort((a, b) => a - b);
    if (sorted.some((number, index) => number !== spec.first_page + index)) {
      const pad = number => String(number).padStart(2, "0");
      emit("ERROR", numbered[0][1], "diagram-page-order", `Page numbers must run consecutively from ${pad(spec.first_page)} without gaps or duplicates; found ${sorted.map(pad).join(", ")}.`);
    } else if (order.some((number, index) => number !== sorted[index])) {
      emit("WARN", numbered[0][1], "diagram-tab-order", "Page tabs are not in number order; the numbering is valid and reordering tabs is optional.");
    }
  }
  return expected;
}
function indexExports(sources, findings) {
  const paths = new Map();
  for (const [source, pages] of sources) {
    for (const [path, page] of pages) {
      if (!paths.has(path)) paths.set(path, []);
      const owners = paths.get(path), [first] = owners;
      if (first && first.source !== source) findings.add("ERROR", source, page.line, "diagram-png-collision",
        `Export ${path} is shared by ${first.source}, page ${repr(first.name)}, and ${source}, page ${repr(page.name)}.`);
      owners.push({ source, ...page });
    }
  }
  return paths;
}
function checkDocument(doc, imageDirs, sources, paths, draft, findings) {
  const emit = findings.forFile(doc);
  const lines = readLines(doc);
  const body = markdownLines(lines, (frontMatterEnd(lines) ?? -1) + 1, (line, message) => emit("WARN", line, "unsupported-markdown", message));
  const uncertain = body.some(([, line]) => lineText(line).includes(UNSUPPORTED_BLOCK));
  const seen = new Set(), last = new Map();
  for (const [line, , raw] of markdownReferences(body)) {
    let path;
    try {
      const url = urlParts(raw);
      if (url.external || url.path.startsWith("/")) continue;
      const candidate = join(dirname(doc), unquote(url.path));
      if (extname(candidate).toLowerCase() !== ".png") continue;
      path = canonicalPath(candidate);
      artifactStat(path);
    } catch (error) { emit("ERROR", line, "diagram-doc-page", `Invalid image reference ${repr(raw)}: ${error.message}.`); continue; }
    if (seen.has(path)) continue;
    const owners = paths.get(path);
    if (!owners) {
      if (imageDirs.has(dirname(path))) emit(draft ? "WARN" : "ERROR", line, "diagram-doc-page", `PNG ${repr(raw)} does not map to any supplied source page.`);
      continue;
    }
    seen.add(path);
    for (const {source, index} of owners) {
      const previous = last.get(source) ?? 0;
      if (!uncertain && index < previous) emit("ERROR", line, "diagram-doc-order", `PNG ${repr(raw)} first appears out of page order for ${source}.`);
      last.set(source, Math.max(index, previous));
    }
  }
  if (uncertain) return;
  for (const [source, pages] of sources) {
    for (const [path, {index, line}] of pages) {
      if (!seen.has(path) && index < (last.get(source) ?? 0)) findings.add("ERROR", source, line, "diagram-doc-unreferenced-order",
        `Unreferenced page ${repr(basename(path))} precedes a page referenced in ${doc}.`);
    }
  }
}
export function checkDrawio(files, spec, flags, findings) {
  const imageDirs = new Set(), sources = new Map();
  for (const source of files) {
    const emit = findings.forFile(source);
    try {
      const images = canonicalPath(flags.images ?? join(dirname(source), "images"));
      const pages = diagramPages(source, images, spec, emit);
      if (pages) { imageDirs.add(images); sources.set(source, pages); }
    } catch (error) { emit("ERROR", 1, "diagram-read", error.message); }
  }
  const paths = indexExports(sources, findings);
  if (flags.doc) {
    try { checkDocument(flags.doc, imageDirs, sources, paths, flags.draft, findings); }
    catch (error) { findings.add("ERROR", flags.doc, 1, "diagram-read", error.message); }
  }
}
