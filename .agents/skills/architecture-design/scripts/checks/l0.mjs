import { checkStructure } from "../lib/structure.mjs";
export function checkL0(file, spec, flags, findings) {
  checkStructure(file, "L0", spec, flags, findings.forFile(file, "l0"));
}
