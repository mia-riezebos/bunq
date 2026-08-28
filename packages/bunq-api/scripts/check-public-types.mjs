import { readFile } from "node:fs/promises";

const publicDeclarations = await Promise.all(
  ["dist/index.d.ts", "dist/client.d.ts", "dist/errors.d.ts"].map((path) => readFile(path, "utf8")),
);
const forbidden = /\b(?:Effect|Layer|Context|Scope|Exit|Cause|Option|Redacted|HttpClient)\b/;

for (const declaration of publicDeclarations) {
  const match = forbidden.exec(declaration);
  if (match !== null) {
    throw new Error(`Public declarations leak Effect type: ${match[0]}`);
  }
}
