# AGENTS.md

## Project overview

`fetch-library-data` is a documentation scraper that fetches library docs, converts HTML to readable text, and saves them for LLM consumption.

- **Entry point:** `cli.mjs` (also exposed as bin `fetch-library-data`)
- **Core logic:** `fetch-library-data.mjs` — default export `fetchLibraryData(library, baseUrl, mainSelector, navSelector)`
- **Output dir:** `context/` (`.txt` + `.json` per library) — gitignored
- **LLM dir:** `llm/` — receives copies via `pnpm copy`

## Key scripts (package.json)

| Script             | What it does                                                              |
| ------------------ | ------------------------------------------------------------------------- |
| `pnpm fetch:<lib>` | Fetch one library's docs                                                  |
| `pnpm fetch-all`   | Run all `fetch:*` scripts serially (one at a time), continuing on failure |
| `pnpm copy`        | `cp ./context/*.txt ./llm/`                                               |
| `pnpm upd`         | `vp update --latest && vpr fetch-all && vpr copy`                         |

Available `fetch:*` scripts: tailwind, valibot:guide, valibot:api, solid, drizzle, svelte, svelte-kit, react, react-router, nextjs, vite, vitest, vanjs, vue, angular, vite-plus, astro, daisyui, zod, typescript, eslint, prettier, biome, tanstack, pinia, vueuse, arktype, effect, hono, fastify, prisma, mongoose, gsap, motion, lit, alpine, htmx, playwright, expo, react-native, wrangler

## Adding a new library

Add to `package.json` scripts:

```json
"fetch:mylib": "vpx ./cli.mjs mylib https://mylib.com/docs 'main' '.nav'"
```

Then run `pnpm fetch:mylib`.

## CLI arguments

```
node cli.mjs <libraryName> [<baseUrl>] [<mainSelector>] [<navSelector>]
```

If `baseUrl` is omitted, the CLI auto-resolves from `fetch:<libraryName>` in `package.json`.

## Tech stack

- `@thednp/domparser` — HTML parsing (replaces `cheerio`)
- `@thednp/domparser/load` — HTML→markdown text extraction (`toText`, replaces `html-to-text` and the abandoned `turndown`)
- Native `fetch` — HTTP (replaces `node-fetch`)
- `@thednp/domparser` tree — nav extraction runs on the parsed main page itself

## Conventions

- Output files: `context/<name>.txt` (index: header + page link list), `context/<name>-<page-slug>.txt` (one file per page, slug = last URL path segment, `index` for root, `-2`/`-3`… on collisions), and `context/<name>.json` (`{ name, version, pages: [...] }`)
- On version change, page files listed in the old JSON are deleted first (stale cleanup); unchanged version = no-op
- In page files, links to sibling pages become `./<name>-<slug>.txt`; other relative links become absolute
- Pages whose title (h1, fallback `<title>`) was already parsed for the same library are skipped as duplicates
- Only `href`/`class`/`id`/`aria-hidden`/`hidden` attributes survive sanitization (class/id are needed by selectors like `.isolate`); Tailwind `[...]` class values would break the tokenizer, so all other attributes are stripped before parsing
- Client-rendered shells (scripts but almost no text in the served HTML) are detected and reported with a warning; those pages cannot be extracted without a headless browser
- Footer chrome ("Last updated", "Edit this page") is stripped per page post-conversion
- domparser selectors support tag/`.class`/`[attr="value"]` only — no `*`, no `a[href]`, no compound `tag.class`, no combinators; use `queryMain()`'s fallback for compound main selectors
- `context/`, `TMP/`, `node_modules/`, `experiments/` are gitignored (`pnpm-lock.yaml` is tracked)

## When modifying code

- `fetch-library-data.mjs` exports `fetchLibraryData` as default
- `cli.mjs` reads `package.json` scripts for auto-resolution
- Run `node --check <file>.mjs` to verify syntax before committing
- Test with `pnpm fetch:<lib>` after changes
