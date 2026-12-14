#!/usr/bin/env node
/**
 * Type-checks every ```typescript / ```ts block of README.md against the package source, so the
 * documentation cannot drift from the API.
 *
 *   npm run check:docs
 *
 * How it works
 *  - each block becomes its own module in node_modules/.cache/readme-check/ (so blocks may reuse
 *    names; inside ONE block a name can only be declared once, as in real code);
 *  - "energy-attestation-sdk" resolves to ../src/index.ts through tsconfig `paths`;
 *  - a few ambient fixtures (`sdk`, `watcherId`, `receipt`, `window.ethereum`, ...) stand in for
 *    values a reader would have; they are declared in globals.d.ts below. A snippet that declares
 *    the same name itself simply shadows the fixture;
 *  - `interface X { ... }` blocks whose name is a type exported by the package are additionally
 *    asserted to be mutually assignable with the real type, so a documented shape cannot drift;
 *  - put `<!-- docs:skip -->` on the line before a fence to exclude a block (pseudo-code only).
 *
 * Errors are reported as README.md:<line>.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "node_modules", ".cache", "readme-check");
const readme = readFileSync(join(root, "README.md"), "utf8");
const lines = readme.split("\n");

// --- exported names of the package (for the interface assertions) ---
const indexSrc = readFileSync(join(root, "src", "index.ts"), "utf8");
const exported = new Set();
for (const m of indexSrc.matchAll(/export\s+(?:type\s+)?\{([^}]*)\}/g)) {
  for (const part of m[1].split(",")) {
    const name = part
      .replace(/\/\/.*$/gm, "")
      .trim()
      .split(/\s+as\s+/)
      .pop();
    if (name) exported.add(name.replace(/^type\s+/, ""));
  }
}

// --- extract blocks ---
const blocks = [];
for (let i = 0; i < lines.length; i++) {
  const open = /^```(typescript|ts)\s*$/.exec(lines[i]);
  if (!open) continue;
  let prev = i - 1;
  while (prev >= 0 && lines[prev].trim() === "") prev--;
  const skip = prev >= 0 && lines[prev].trim() === "<!-- docs:skip -->";
  let j = i + 1;
  while (j < lines.length && !/^```\s*$/.test(lines[j])) j++;
  if (!skip) blocks.push({ startLine: i + 2, code: lines.slice(i + 1, j).join("\n") });
  i = j;
}

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const globals = `import type {
  AttestParams,
  EnergyQuery,
  EnergySDK,
  Network,
} from "energy-attestation-sdk";
import type { Eip1193Provider, Signer, TransactionReceipt } from "ethers";

declare global {
  // Values a reader would already have; see scripts/check-readme-snippets.mjs.
  const sdk: EnergySDK;
  const reader: EnergySDK;
  const monitor: EnergyQuery;
  const ownerSdk: EnergySDK;
  const currentOwnerSdk: EnergySDK;
  const newOwnerSdk: EnergySDK;
  const query: EnergyQuery;
  const watcherId: bigint;
  const projectId: bigint;
  const uid: string;
  const params: AttestParams;
  const receipt: TransactionReceipt;
  const signer: Signer;
  const newOwnerAddress: string;
  const network: Network;
  const process: { env: Record<string, string | undefined> };
  interface Window {
    ethereum: Eip1193Provider;
  }
  const window: Window;
}
`;
writeFileSync(join(outDir, "globals.d.ts"), globals);
writeFileSync(
  join(outDir, "tsconfig.json"),
  JSON.stringify(
    {
      compilerOptions: {
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        lib: ["ES2022", "DOM"],
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        isolatedModules: true,
        types: [],
        paths: { "energy-attestation-sdk": [join(root, "src", "index.ts")] },
      },
      include: ["./*.ts", "./globals.d.ts"],
    },
    null,
    2,
  ),
);

const files = new Map(); // file name -> block
blocks.forEach((b, n) => {
  const name = `snippet-${String(n + 1).padStart(3, "0")}.ts`;
  let code = `export {};\n${b.code}\n`;
  const asserts = [];
  // non-generic `interface X ... {` and `type X = ...` whose name is exported by the package
  for (const m of b.code.matchAll(/^(?:interface|type)\s+(\w+)(?!\w|<)/gm)) {
    if (exported.has(m[1])) asserts.push(m[1]);
  }
  const assertLines = new Map(); // generated line number -> documented type name
  if (asserts.length > 0) {
    code += `import type * as __Real from "energy-attestation-sdk";\n`;
    code += `type __Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;\n`;
    for (const a of asserts) {
      code += `export const __same_${a}: __Same<${a}, __Real.${a}> = true;\n`;
      assertLines.set(code.split("\n").length - 1, a);
    }
  }
  writeFileSync(join(outDir, name), code);
  files.set(name, { ...b, assertLines });
});

let output = "";
try {
  execFileSync(join(root, "node_modules", ".bin", "tsc"), ["-p", join(outDir, "tsconfig.json")], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
} catch (e) {
  output = `${e.stdout ?? ""}${e.stderr ?? ""}`;
}

if (!output.trim()) {
  console.log(`README snippets: ${blocks.length} typescript blocks type-check.`);
  process.exit(0);
}

const re = /^(?:.*\/)?(snippet-\d+\.ts)\((\d+),(\d+)\): (.*)$/;
const out = [];
for (const raw of output.split("\n")) {
  const m = re.exec(raw);
  if (m) {
    const b = files.get(m[1]);
    // line 1 of the generated file is `export {};`, so code line k is README line startLine + k - 2
    const typeName = b?.assertLines.get(Number(m[2]));
    if (typeName) {
      out.push(
        `README.md:${b.startLine}: the documented \`${typeName}\` does not match the exported type (fields, optionality or types differ)`,
      );
      continue;
    }
    const line = b ? b.startLine + Number(m[2]) - 2 : "?";
    out.push(`README.md:${line}: ${m[4]}`);
  } else if (raw.trim()) {
    out.push(raw);
  }
}
console.error(out.join("\n"));
console.error(`\nREADME snippets: type errors above (${blocks.length} blocks checked).`);
process.exit(1);
