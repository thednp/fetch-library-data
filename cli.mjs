#!/usr/bin/env node
// cli.mjs

import fs from "node:fs";
import path from "node:path";
import fetchLibraryData from "./fetch-library-data.mjs";

/**
 * Parse a shell command string into arguments, respecting single and double quotes.
 * @param {string} script
 * @returns {string[]}
 */
function parseShellArgs(script) {
  const rest = script.replace(/^vpx\s+\.\/cli\.mjs\s+/, "");
  const args = [];
  let current = "";
  let inSingle = false;
  let inDouble = false;
  for (const ch of rest) {
    if (ch === "'" && !inDouble) {
      inSingle = !inSingle;
      if (!inSingle) {
        args.push(current);
        current = "";
      }
    } else if (ch === '"' && !inSingle) {
      inDouble = !inDouble;
      if (!inDouble) {
        args.push(current);
        current = "";
      }
    } else if (ch === " " && !inSingle && !inDouble) {
      if (current) {
        args.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) args.push(current);
  return args;
}

/**
 * Read package.json and return the `fetch:*` script entries as objects.
 * @returns {{ name: string, baseUrl: string, mainSelector?: string, navSelector?: string }[]}
 */
function listFetchScripts() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve("package.json"), "utf-8"));
    return Object.keys(pkg.scripts || {})
      .filter((k) => k.startsWith("fetch:"))
      .map((k) => {
        // args[0] = libraryName, args[1] = baseUrl, args[2] = mainSelector, args[3] = navSelector
        const args = parseShellArgs(pkg.scripts[k]);
        return {
          name: k.replace(/^fetch:/, ""),
          baseUrl: args[1] || "",
          mainSelector: args[2],
          navSelector: args[3],
        };
      });
  } catch {
    return [];
  }
}

/**
 * Print the CLI help text, including all available fetch:* scripts.
 */
function printHelp() {
  const scripts = listFetchScripts();
  const scriptList = scripts.length
    ? "\nAvailable libraries (fetch:* scripts in package.json — pass just the name to use one):\n" +
      scripts
        .map(
          (s) =>
            `  ${s.name.padEnd(16)} ${s.baseUrl}` +
            (s.mainSelector ? `  [main: ${s.mainSelector}]` : "") +
            (s.navSelector ? `  [nav: ${s.navSelector}]` : ""),
        )
        .join("\n") +
      "\n"
    : "";
  console.log(`
fetch-library-data — fetch library docs and convert them to LLM-ready .txt files

Usage:
  npx fetch-library-data <libraryName> [<baseUrl>] [<mainSelector>] [<navSelector>]
  npx fetch-library-data <libraryName>        auto-resolves args from fetch:<libraryName> in package.json
  pnpm fetch:<libraryName>                     same, via the package.json script
  npx fetch-library-data --help                this help

Params:
  libraryName    npm package name of the library (used for the version check);
                 may carry an instruction suffix, e.g. valibot[guide]
  baseUrl        base URL of the docs; omit it to auto-resolve from package.json
  mainSelector   CSS selector of the main content element (default: article,main)
  navSelector    CSS selector of the navigation element (default: auto-detected)

Output (written to context/):
  <name>.txt               index: header (name, version, date) + links to all page files
  <name>-<page-slug>.txt   one clean text file per docs page
  <name>.json              { name, version, pages: [...] } — version tracking + stale-file cleanup
  In page files, links to sibling pages become ./<name>-<slug>.txt; other links stay absolute.
  On version change, old page files are deleted first. Unchanged version = no-op.

Examples:
  npx fetch-library-data angular
  npx fetch-library-data mylib https://mylib.com/docs 'main' '.nav'
  pnpm fetch:zod
${scriptList}
`);
}

// Get command-line arguments
const libraryName = process.argv[2];
const baseUrl = process.argv[3];
const mainSelector = process.argv[4];
const navSelector = process.argv[5];

if (!libraryName || ["-h", "--help", "help"].includes(libraryName)) {
  printHelp();
  process.exit(libraryName ? 0 : 1);
}

// Auto-resolve from package.json if baseUrl not provided
let resolvedBaseUrl = baseUrl;
let resolvedMainSelector = mainSelector;
let resolvedNavSelector = navSelector;

if (!resolvedBaseUrl) {
  const script = listFetchScripts().find((s) => s.name === libraryName);
  if (script) {
    resolvedBaseUrl = script.baseUrl;
    if (!resolvedMainSelector) resolvedMainSelector = script.mainSelector;
    if (!resolvedNavSelector) resolvedNavSelector = script.navSelector;
  } else {
    console.error(
      `\n x No baseUrl given and no "fetch:${libraryName}" script found in package.json.\n`,
    );
    printHelp();
    process.exit(1);
  }
}

fetchLibraryData(libraryName, resolvedBaseUrl, resolvedMainSelector, resolvedNavSelector)
  .then((res) => res)
  .catch((error) => {
    console.error(error?.message || error);
    process.exit(1);
  })
  .finally(() => {
    console.log("✔️ Documentation fetched and updated successfully!");
  });
