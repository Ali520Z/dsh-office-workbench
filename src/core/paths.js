import { existsSync } from "node:fs";
import path from "node:path";

/** Strip matching single or double quotes around a path typed in a command. */
export function quotePath(rawInput) {
  let value = String(rawInput ?? "").trim();
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/** Pick a sibling PDF path that never overwrites an existing document. */
export function uniqueSiblingPdf(inputPath, suffix = "_A4竖版拆分") {
  const directory = path.dirname(inputPath);
  const stem = path.basename(inputPath, path.extname(inputPath));
  let candidate = path.join(directory, `${stem}${suffix}.pdf`);
  let counter = 2;
  while (existsSync(candidate)) {
    candidate = path.join(directory, `${stem}${suffix}_${counter}.pdf`);
    counter += 1;
  }
  return candidate;
}

export function resultFromError(error) {
  return {
    kind: "error",
    text: error instanceof Error ? error.message : String(error),
  };
}
