# fetch-library-data

Fetch documentation from library websites and convert it to clean, LLM-ready text files.

## What it does

`fetch-library-data` crawls a documentation site, extracts the main content from every page, strips navigation chrome and CSS clutter, converts HTML to readable text, and saves everything as `.txt` files in `context/`. You can then copy them to `llm/` for feeding to AI assistants.

It was built as a replacement for the abandoned [`turndown`](https://github.com/domchristie/turndown) (last updated ~2018) and `cheerio`-based scraping, using:

- **[`@thednp/domparser`](https://github.com/thednp/domparser)** — lightweight, fast HTML parser (replaces `cheerio`)
- **[`@thednp/domparser/load`](https://github.com/thednp/domparser#readme)** — dependency-free HTML→markdown text extraction (`toText`, replaces `html-to-text` and `turndown`)
- **Native `fetch`** — Node 18+ built-in (replaces `node-fetch`)

## Install

This package is **not published to npm/jsr** — install it straight from GitHub:

```sh
# npm
npm install github:thednp/fetch-content
```

```sh
# pnpm
pnpm add github:thednp/fetch-content
```

```sh
# bun
bun add github:thednp/fetch-content
```

```sh
# vite+
vp add github:thednp/fetch-content
```

Or clone the repo and use it locally:

```bash
git clone https://github.com/thednp/fetch-content.git
cd fetch-content
pnpm install
```

## Usage

### Via pnpm scripts (recommended)

```bash
# Fetch a single library
pnpm fetch:angular
pnpm fetch:vue
pnpm fetch:solid
pnpm fetch:vite-plus
pnpm fetch:astro
pnpm fetch:zod
pnpm fetch:hono
pnpm fetch:playwright
# ...see package.json for all 40+ fetch:* scripts

# Fetch all libraries one at a time (serial, continues on failure)
pnpm fetch-all

# Update dependencies, fetch all, and copy to llm/
pnpm upd

# Copy context/*.txt to llm/
pnpm copy
```

### Via CLI directly

```bash
# Auto-resolves URL and selectors from package.json scripts
npx fetch-library-data angular
npx fetch-library-data vue

# Or pass arguments manually
node cli.mjs <libraryName> [<baseUrl>] [<mainSelector>] [<navSelector>]

# Example
node cli.mjs mylib https://example.com/docs 'main' '.nav'
```

If you run `node cli.mjs <libraryName>` without a URL, it looks up `fetch:<libraryName>` in `package.json` scripts and uses those settings.

### Adding a new library

Add a script to `package.json`:

```json
"fetch:mylib": "vpx ./cli.mjs mylib https://mylib.com/docs 'main' '.nav'"
```

Then run:

```bash
pnpm fetch:mylib
```

## Output

Each fetch produces an index plus one file per page in `context/`:

| File                     | Purpose                                                                     |
| ------------------------ | --------------------------------------------------------------------------- |
| `<name>.txt`             | Index: header (name, version, date) + a link list of all page files         |
| `<name>-<page-slug>.txt` | One clean text file per documentation page                                  |
| `<name>.json`            | Version tracking + page file list (`{ "name", "version", "pages": [...] }`) |

The page slug is the last URL path segment (`https://svelte.dev/docs/svelte/getting-started` → `svelte-getting-started.txt`; root pages → `index`; collisions get `-2`, `-3`, … suffixes).

Inside a page file, links to other pages of the same library point at their sibling file (`[Getting started](./svelte-getting-started.txt)`); all other links stay absolute. Footer chrome ("Last updated", "Edit this page", etc.) is stripped, and pages whose title was already parsed for the same library are skipped as duplicates.

When the library version changes, the page files listed in the old `<name>.json` are deleted before the new ones are written, so stale pages never linger. If the version is unchanged, the fetch is a no-op.

The `copy` script (`pnpm copy`) copies all `context/*.txt` into `llm/` for LLM consumption.

## Example output

`context/vanjs.txt` (the index):

```
vanjs

version: 0.1.1

last updated: 2026-12-09T13:05:16.819Z

-------------------------------------------------------------------------------

## Pages

- [VanJS: Getting Started](./vanjs-start.txt) — https://vanjs.org/start
- [VanJS: Tutorial and API Reference](./vanjs-tutorial.txt) — https://vanjs.org/tutorial
- [VanJS: Learning by Example](./vanjs-demo.txt) — https://vanjs.org/demo
...
```

`context/vanjs-start.txt` (one page):

```
VANJS: GETTING STARTED

> Truth is ever to be found in the simplicity, and not in the multiplicity
> and confusion of things.
>
> -- Isaac Newton

To get started, add the line below to your script:

import van from "https://cdn.jsdelivr.net/gh/vanjs-org/van/public/van-1.6.2.min.js"
...
```

## Requirements

- Node.js >= 18 (native `fetch`)
- pnpm (recommended package manager)

## License

MIT
