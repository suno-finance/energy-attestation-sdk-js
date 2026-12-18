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
 *  - every top-level `interface X` / `type X` declared in a block must be a type exported by the
 *    package, and is asserted to be IDENTICAL to it (strict type equality: same fields, same
 *    optionality, same types; generics are instantiated with a probe type). A documented
 *    declaration whose name is not exported fails the check, so nothing is silently unchecked;
 *  - a nested interface/type, an enum, a class or a namespace member that reuses the name of an
 *    exported type fails (only top-level interface/type are asserted);
 *  - every TS/JS-like fence (typescript, ts, tsx, javascript, js, jsx, mts, cts; any indentation,
 *    ``` or ~~~) is either checked (`typescript` / `ts`, extra info words allowed) or must be
 *    preceded by `<!-- docs:skip <reason> -->` (reason mandatory); otherwise the check fails.
 *
 * What this guarantees: snippets compile against the current source, and documented declarations
 * of exported types equal them. It does NOT check prose, tables, or comments inside snippets.
 *
 * Errors are reported as README.md:<line>.
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outDir = join(root, "node_modules", ".cache", "readme-check");
const readme = readFileSync(join(root, "README.md"), "utf8");
const lines = readme.split(/\r?\n/); // CRLF-safe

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
// Every fenced block is looked at (any indentation, ``` or ~~~, any info string). A fence whose
// language is TS/JS-like must either be checked (`typescript` / `ts`, extra info words allowed) or
// be preceded by `<!-- docs:skip <reason> -->`; anything else fails, so no code is silently skipped.
const TS_LIKE = new Set(["typescript", "ts", "tsx", "javascript", "js", "jsx", "mts", "cts"]);
const CHECKED = new Set(["typescript", "ts"]);
const blocks = [];
const fenceProblems = [];
let tsFencesSeen = 0; // typescript / ts fences, checked or skipped with a reason
for (let i = 0; i < lines.length; i++) {
  // optional indentation and blockquote markers, then ``` or ~~~, then the info string
  const open = /^([ \t]*(?:>[ \t]*)*)(`{3,}|~{3,})([^\r\n]*)$/.exec(lines[i]);
  if (!open) continue;
  const prefix = open[1];
  const fence = open[2];
  const info = open[3].trim();
  // language = first word of the info string, tolerating `{.ts}`, `ts:title`, `js,ignore`, `ts{1}`
  const lang = (/^[a-z]+/i.exec(info.replace(/^[{.\s]+/, "")) ?? [""])[0].toLowerCase();
  let j = i + 1;
  const closer = new RegExp(`^[ \\t]*(?:>[ \\t]*)*${fence[0]}{${fence.length},}[ \\t]*$`);
  while (j < lines.length && !closer.test(lines[j])) j++;
  if (TS_LIKE.has(lang)) {
    let prev = i - 1;
    while (prev >= 0 && lines[prev].replace(/^[\s>]+/, "").trim() === "") prev--;
    const prevText = prev >= 0 ? lines[prev].replace(/^[\s>]+/, "").trim() : "";
    if (lang === "typescript" || lang === "ts") tsFencesSeen++;
    if (/^<!-- docs:skip\s*-->$/.test(prevText)) {
      fenceProblems.push(
        `README.md:${prev + 1}: docs:skip needs a reason: <!-- docs:skip <reason> -->`,
      );
    } else if (/^<!-- docs:skip \S.*-->$/.test(prevText)) {
      // explicitly skipped, with a reason
    } else if (CHECKED.has(lang)) {
      const quoted = prefix.includes(">");
      const code = lines
        .slice(i + 1, j)
        .map((l) =>
          quoted
            ? l.replace(/^[ \t]*(?:>[ \t]?)+/, "")
            : l.slice(Math.min(prefix.length, l.length - l.trimStart().length)),
        )
        .join("\n");
      blocks.push({ startLine: i + 2, code });
    } else {
      fenceProblems.push(
        `README.md:${i + 1}: \`${lang}\` fence is not checked: use \`typescript\`, or put <!-- docs:skip <reason> --> before it`,
      );
    }
  }
  i = j;
}
// Independent sanity count: a naive scan for ts/typescript openers must not find more fences than
// the parser accounted for, and "zero fences" is never a pass.
const naive = lines.filter((l) =>
  /^[\s>]*(?:`{3,}|~{3,})[{.\s]*(?:ts|typescript)(?![a-z])/i.test(l),
);
if (tsFencesSeen === 0 || tsFencesSeen < naive.length) {
  fenceProblems.push(
    `README.md: found ${tsFencesSeen} typescript fences but a naive scan sees ${naive.length}; refusing to report success`,
  );
}
if (fenceProblems.length > 0) {
  console.error(fenceProblems.join("\n"));
  console.error("\nREADME snippets: unchecked code fences (see above).");
  process.exit(1);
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
  const sourceOwnerSdk: EnergySDK;
  const targetOwnerSdk: EnergySDK;
  const query: EnergyQuery;
  const watcherId: bigint;
  const projectId: bigint;
  const targetWatcherId: bigint;
  const expectedToWatcherId: bigint;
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

const failures = [];
const files = new Map(); // file name -> block
blocks.forEach((b, n) => {
  const name = `snippet-${String(n + 1).padStart(3, "0")}.ts`;
  let code = `export {};\n${b.code}\n`;
  const asserts = []; // { name, args }
  // Every declaration, at any indentation. Top-level interface/type of an exported name are
  // asserted; any other declaration (nested, enum, class, namespace member) that reuses the name of
  // an exported type would be silently unchecked, so it fails instead.
  for (const m of b.code.matchAll(
    /^([ \t]*)(?:export\s+)?(?:declare\s+)?(?:abstract\s+)?(interface|type|enum|namespace|class)\s+(\w+)(?=\s*(?:[<={]|extends\b|implements\b))(<[^>{=]*>)?/gm,
  )) {
    const [, indentText, kind, declName, generics] = m;
    const declLine = b.startLine + b.code.slice(0, m.index).split("\n").length - 1;
    const topLevelCheckable = indentText === "" && (kind === "interface" || kind === "type");
    if (!topLevelCheckable) {
      if (exported.has(declName)) {
        failures.push(
          `README.md:${declLine}: documented ${kind} \`${declName}\` reuses an exported type name but only top-level interface/type declarations are asserted: rename it or make it a top-level interface/type`,
        );
      }
      continue;
    }
    if (!exported.has(declName)) {
      failures.push(
        `README.md:${declLine}: documented \`${declName}\` is not exported from src/index.ts, so it cannot be checked: export it, or drop it from the snippet`,
      );
      continue;
    }
    const arity = generics ? generics.split(",").length : 0;
    asserts.push({
      name: declName,
      args: arity ? `<${Array(arity).fill("__Probe").join(", ")}>` : "",
    });
  }
  const assertLines = new Map(); // generated line number -> documented type name
  if (asserts.length > 0) {
    code += `import type * as __Real from "energy-attestation-sdk";\n`;
    code += `type __Probe = { readonly __probe: unique symbol };\n`;
    code += `type __Eq<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : never;\n`;
    for (const a of asserts) {
      code += `export const __same_${a.name}: __Eq<${a.name}${a.args}, __Real.${a.name}${a.args}> = true;\n`;
      assertLines.set(code.split("\n").length - 1, a.name);
    }
  }
  writeFileSync(join(outDir, name), code);
  files.set(name, { ...b, assertLines });
});
if (failures.length > 0) {
  console.error(failures.join("\n"));
  console.error("\nREADME snippets: unchecked documented types (see above).");
  process.exit(1);
}

// Run the real tsc with the current node: no .bin shim, so it works on every platform, and any
// failure to START it is a failure of this check (never a silent pass).
let tsc;
try {
  tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc");
} catch (e) {
  console.error(
    `README snippets: cannot resolve typescript/bin/tsc (${e.message}); is it installed?`,
  );
  process.exit(1);
}
const run = spawnSync(process.execPath, [tsc, "-p", join(outDir, "tsconfig.json")], {
  encoding: "utf8",
});
if (run.error || run.signal || run.status === null) {
  console.error(
    `README snippets: could not run tsc (${run.error?.message ?? `signal ${run.signal ?? "none"}`})`,
  );
  process.exit(1);
}
const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
if (run.status === 0) {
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
console.error(
  out.length > 0 ? out.join("\n") : `tsc exited with status ${run.status} and no output`,
);
console.error(`\nREADME snippets: type errors above (${blocks.length} blocks checked).`);
process.exit(1);
