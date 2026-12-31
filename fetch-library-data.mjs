import fs from "node:fs";
import path from "node:path";
import { DomParser } from "@thednp/domparser/dom-parser";
import { Parser } from "@thednp/domparser/parser";
import { parsePage } from "@thednp/domparser/load";

/** @typedef {import("@thednp/domparser").RootNode} RootNode */

/**
 * The attributes that survive the sanitization.
 * `href` is needed for the markdown link conversion, `aria-hidden`/`hidden`
 * mark the hover only tooltip content inside code blocks, `class`/`id` are
 * needed by the main/nav selectors of some sites (e.g. tailwind uses `.isolate`).
 * @type {Set<string>}
 */
const KEEP_ATTRS = new Set(["href", "aria-hidden", "hidden", "class", "id"]);

/**
 * Rewrites a tag, it keeps the attributes of `KEEP_ATTRS` and encodes the `>`
 * characters of their values, the tokenizer ends a tag at the first `>` it
 * finds, even when it sits inside a quoted value.
 * @param {string} tag the tag markup, e.g. `<div class="a > b">`
 * @returns {string} sanitized tag markup
 */
function sanitizeTag(tag) {
  const match = /^<(\/?)([a-zA-Z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)(\/?)>$/.exec(tag);
  // comments, doctypes and processing instructions are kept as they are
  if (!match) return tag;
  const [, slash, name, attrs, selfClose] = match;
  let out = `<${slash}${name}`;
  const attrRe = /([^\s=/>]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]*))?/g;
  let attr;
  while ((attr = attrRe.exec(attrs)) !== null) {
    const attrName = attr[1];
    if (!KEEP_ATTRS.has(attrName.toLowerCase())) continue;
    let value = attr[2] || "";
    if (value) {
      const quote = value[0];
      const quoted = quote === '"' || quote === "'";
      const inner = quoted ? value.slice(1, -1) : value;
      const safe = inner.replace(/>/g, ">");
      value = quoted ? `${quote}${safe}${quote}` : safe;
    }
    out += value ? ` ${attrName}=${value}` : ` ${attrName}`;
  }
  out += selfClose ? " />" : ">";
  return out;
}

/**
 * Strip the HTML attributes that are not needed for the documentation.
 * Tailwind CSS uses [...] in class values (e.g. not-has-[>code]) which breaks
 * HTML parsers, the `>` of the kept values is encoded to avoid that.
 * The scanner is quote aware, a value that contains the other quote character
 * (e.g. `title="it's"`) does not break the markup.
 * @param {string} html
 * @returns {string} sanitized HTML
 */
function sanitizeHtml(html) {
  let out = "";
  let index = 0;
  const len = html.length;
  while (index < len) {
    const start = html.indexOf("<", index);
    if (start < 0) {
      out += html.slice(index);
      break;
    }
    out += html.slice(index, start);
    // find the end of the tag, the quoted values may contain a `>`
    let end = start + 1;
    let quote = "";
    while (end < len) {
      const char = html[end];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
      end += 1;
    }
    if (end >= len) {
      out += html.slice(start);
      break;
    }
    out += sanitizeTag(html.slice(start, end + 1));
    index = end + 1;
  }
  return out;
}

/**
 * Whether the installed DomParser can repair tag imbalances itself.
 * Probed once: `DomParser({ lenient: true })` never throws on imbalanced HTML,
 * so successfully parsing known-bad markup proves support.
 * @type {boolean}
 */
const supportsLenient = (() => {
  // probe silently: lenient parsing logs repair warnings, don't pollute CLI output
  const { warn, error, log } = console;
  console.warn = console.error = console.log = () => {};
  try {
    DomParser({ lenient: true }).parseFromString("<div><p>a</div>");
    return true;
  } catch {
    return false;
  } finally {
    console.warn = warn;
    console.error = error;
    console.log = log;
  }
})();

/**
 * Fetch a URL and return a DomParser root for its HTML.
 * Uses native fetch (Node 18+) which is more reliable than cheerio.fromURL
 * which can throw "Invalid URL" on redirecting URLs.
 *
 * DomParser repairs imbalanced real-world HTML on its own via `lenient` mode, so
 * the light `Parser` fallback and the `ensureQueryable` shims are only needed when
 * an older domparser without `lenient` support is installed.
 * @param {string} url
 * @returns {Promise<RootNode>} domparser root node with querySelector/querySelectorAll
 */
async function getDom(url) {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} for ${url}`);
  }
  let html = await response.text();
  html = sanitizeHtml(html);

  return parseHtml(html);
}

/**
 * Parse an HTML string into a domparser root, using `lenient` mode when supported.
 * @param {string} html sanitized HTML
 * @returns {object} domparser root node
 */
function parseHtml(html) {
  if (supportsLenient) {
    return DomParser({ lenient: true, preserveWhitespace: true }).parseFromString(html).root;
  }
  // Older domparser (no `lenient`): parse strict, fall back to the light Parser
  try {
    return DomParser({ preserveWhitespace: true }).parseFromString(html).root;
  } catch {
    // DomParser is strict about HTML; fall back to lenient Parser
    return ensureQueryable(Parser({ preserveWhitespace: true }).parseFromString(html).root);
  }
}

/**
 * Query the main content element. domparser does not support compound
 * selectors like `article.mdx`, so when the full selector matches nothing
 * we retry with its class/id component (e.g. `.mdx`).
 * @param {object} root domparser root node
 * @param {string} selector the main selector, e.g. `article,main` or `article.mdx`
 * @returns {object|null} the matched element or null
 */
function queryMain(root, selector) {
  let main = root.querySelector(selector);
  if (main) return main;
  for (const part of selector.split(",")) {
    const component = /[.#][\w-]+/.exec(part.trim());
    if (component) {
      main = root.querySelector(component[0]);
      if (main) return main;
    }
  }
  return null;
}

/**
 * Ensure a root node has querySelector/querySelectorAll/innerHTML/remove/setAttribute/getAttribute.
 * DomParser nodes have them natively; Parser nodes do not, so we shim them.
 * @param {object} root
 * @returns {object} root with all needed DOM methods
 */
function ensureQueryable(root) {
  if (
    root.querySelector &&
    root.querySelectorAll &&
    root.innerHTML !== undefined &&
    root.remove &&
    root.setAttribute &&
    root.getAttribute &&
    root.removeAttribute
  ) {
    return root;
  }
  // Simple tag/class/id selector shim for light Parser nodes
  function match(node, selector) {
    if (selector.startsWith(".")) {
      return node.attributes && node.attributes.class === selector.slice(1);
    }
    if (selector.startsWith("#")) {
      return node.attributes && node.attributes.id === selector.slice(1);
    }
    return node.tagName && node.tagName.toLowerCase() === selector.toLowerCase();
  }
  function qsa(node, selector) {
    const results = [];
    function walk(n) {
      if (match(n, selector)) results.push(n);
      if (n.children) {
        for (const child of n.children) walk(child);
      }
    }
    walk(node);
    return results;
  }
  function qs(node, selector) {
    const found = qsa(node, selector);
    return found[0] || null;
  }
  function innerHTML(node) {
    if (!node.children) return "";
    return node.children
      .map((c) => {
        if (c.nodeName === "#text") return c.nodeValue || "";
        if (c.nodeName === "#comment") return `<!--${c.nodeValue}-->`;
        const attrs = Object.entries(c.attributes || {})
          .map(([k, v]) => ` ${k}="${v}"`)
          .join("");
        const childrenHtml = innerHTML(c);
        return `<${c.tagName.toLowerCase()}${attrs}>${childrenHtml}</${c.tagName.toLowerCase()}>`;
      })
      .join("");
  }
  function remove(node) {
    if (node.parentNode) {
      const idx = node.parentNode.children.indexOf(node);
      if (idx >= 0) node.parentNode.children.splice(idx, 1);
      node.parentNode = null;
    }
  }
  function setAttribute(node, k, v) {
    node.attributes = node.attributes || {};
    node.attributes[k] = v;
  }
  function getAttribute(node, k) {
    return node.attributes && node.attributes[k];
  }
  // Attach shims to root and all descendants
  function attach(node) {
    if (!node.querySelector) node.querySelector = (s) => qs(node, s);
    if (!node.querySelectorAll) node.querySelectorAll = (s) => qsa(node, s);
    if (node.innerHTML === undefined) {
      Object.defineProperty(node, "innerHTML", { get: () => innerHTML(node), configurable: true });
    }
    if (!node.remove) node.remove = () => remove(node);
    if (!node.setAttribute) node.setAttribute = (k, v) => setAttribute(node, k, v);
    if (!node.getAttribute) node.getAttribute = (k) => getAttribute(node, k);
    if (!node.removeAttribute)
      node.removeAttribute = (k) => {
        if (node.attributes) delete node.attributes[k];
      };
    if (node.children) {
      for (const child of node.children) {
        try {
          child.parentNode = node;
        } catch {}
        attach(child);
      }
    }
  }
  attach(root);
  return root;
}
/**
 * Remove hover-only tooltip content. Syntax highlighters such as Twoslash
 * duplicate type information in `aria-hidden="true"` popovers inside code
 * blocks; in a text dump they would dominate the block and displace the
 * visible sample, so they are dropped before serialization.
 * @param {object} root domparser root node
 */
function stripAriaHidden(root) {
  root?.querySelectorAll?.('[aria-hidden="true"]').forEach((el) => el.remove());
}

/**
 * Whether the page looks like a client-rendered single page application
 * shell: it carries scripts but almost no text content in the served HTML.
 * Mirrors the `spa.shell` signal of `@thednp/domparser/load`. Content of
 * such pages cannot be extracted without a headless browser.
 * @param {object} root domparser root node
 */
function looksLikeShell(root) {
  if (!root.querySelectorAll("script").length) return false;
  const text = (root.querySelector("body")?.textContent || "").replace(/\s+/g, " ").trim();
  return text.length < 250;
}

/**
 * Collect the text of each pre element of a parsed page, unique.
 * @param {object} page the parsed page (has a root)
 * @returns {string[]} the pre texts
 */
function collectPreTexts(page) {
  const texts = [];
  const pres = page.root?.querySelectorAll?.("pre") ?? [];
  for (const pre of pres) {
    const text = pre.textContent;
    if (text?.length && !texts.includes(text)) {
      texts.push(text);
    }
  }
  return texts;
}

/**
 * Wrap each pre block in --- separators with a blank line before and
 * after, so code is clearly delimited from the surrounding text.
 * @param {object} page the parsed page
 * @param {string} pageText the text produced by toText
 * @returns {string} the pageText with the pre blocks wrapped
 */
function wrapPreBlocks(page, pageText) {
  let out = pageText;
  for (const text of collectPreTexts(page)) {
    const index = out.indexOf(text);
    if (index >= 0) {
      // the pre text usually ends with a newline; make sure it does so
      // that the closing --- starts on its own line
      const code = text.endsWith("\n") ? text : text + "\n";
      out = out.slice(0, index) + "\n---\n" + code + "---\n\n" + out.slice(index + code.length);
    }
  }
  return out;
}

/**
 * Normalize a URL for comparison: drop the hash and a trailing slash
 * (except for the root path), so `/docs/overview` and `/docs/overview/#x`
 * map to the same page.
 * @param {string} url
 * @returns {string}
 */
function normalizeUrl(url) {
  try {
    const u = new URL(url);
    u.hash = "";
    if (u.pathname !== "/" && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.href;
  } catch {
    return url;
  }
}

/**
 * Derive a file-system friendly page slug from a URL: the last path segment,
 * lowercased, with unsafe characters replaced by `-`. Root/trailing-slash
 * URLs become `index`, known file extensions are stripped.
 * @param {string} url
 * @returns {string}
 */
function slugify(url) {
  let pathname;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return "page";
  }
  const segments = pathname.split("/").filter(Boolean);
  let last = (segments.pop() || "index").replace(/\.(html?|mdx?)$/i, "");
  last = last
    .toLowerCase()
    .replace(/[^a-z0-9-_$]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return last || "index";
}

/**
 * Utility that finds a nav element and extracts an array of all links
 * @param {string | undefined} page
 * @param {object | undefined} doc the domparser root node
 * @param {string | undefined} navSelector the CSS selector for the navigation element
 * @returns {string[]} an array with all pages
 */
function getPages(page, doc, navSelector) {
  if (!doc) return console.warn("Document context not provided");
  if (!page || !page?.length) return console.warn("Page URL not provided");
  const { host } = new URL(page || "");

  if (!host?.length) return console.warn("Page URL not provided");

  const pages = [];
  // identify all potential nav elements
  const ALL = [...doc.getElementsByTagName("*")].filter(
    (n) =>
      (navSelector && n.matches(navSelector)) ||
      n.matches("nav,.nav,ul,[class^=nav-],[class*=nav],[class^=list-],aside"),
  );
  const LENGTH = ALL.length;
  let INDEX = 0;
  let potentialNavs = [];
  let currentElement;
  let currentLinks;

  while (INDEX < LENGTH) {
    currentElement = ALL[INDEX];
    INDEX += 1;
    currentLinks = [...currentElement.getElementsByTagName("A")];

    if (currentLinks.length) potentialNavs.push({ element: currentElement, links: currentLinks });
  }
  const max = potentialNavs.length ? Math.max(...potentialNavs.map((n) => n.links.length)) : 0;
  // identify the main nav element
  const nav = max ? potentialNavs.find((n) => n.links.length === max) : null;

  if (!nav) {
    throw new Error("x Error: a valid nav element not found. Aborting...");
  }

  nav.links.forEach((link) => {
    const href = link.getAttribute("href");
    const target = link.getAttribute("target");
    if (target === "_blank") return;
    if (!href?.length) return;
    try {
      const resolved = new URL(href, page);
      // skip malformed / external / fragment / non-http(s) URLs (mailto:, javascript:, ...)
      if (resolved.protocol !== "http:" && resolved.protocol !== "https:") return;
      if (resolved.href.includes(host)) {
        pages.push(resolved.href);
      }
    } catch {
      // skip malformed / external / fragment URLs
    }
  });
  return pages;
}

/**
 * Returns the latest version
 * @param {string} libraryName
 * @returns {Promise<string>}
 */
async function checkLatestVersion(libraryName) {
  const response = await fetch(`https://registry.npmjs.org/${libraryName}/latest`);
  const data = await response.json();
  // Return the latest version
  if (response.status === 200) {
    return data.version;
    // Throw an error
  } else {
    throw new Error(`x Error fetching latest version for "${libraryName}" package: ` + data);
  }
}

/**
 * Check for latest library version and update documentation
 *
 * @param {string} library the library name and instruction
 * @param {string} baseUrl the base URL of the documentation
 * @param {string?} mainSelector the selector for the main element
 * @param {string?} navSelector the CSS selector for the navigation element
 *
 * @example
 * // Example usage
 * fetchLibraryData(
 *  'drizzle-orm',
 *  'https://orm.drizzle.team/docs/overview',
 *  'https://registry.npmjs.org/drizzle-orm/latest',
 *  'article,main'
 * );
 * fetchLibraryData(
 *  'angular',
 *  'https://angular.dev/overview',
 *  'main',
 *  '.docs-navigation-list'
 * );
 */
async function fetchLibraryData(library, baseUrl, mainSelector, navSelector) {
  const [libraryName, instruction] = library.split("[").map((s) => s.replace("]", ""));
  const contextFolderPath = path.resolve("context");
  const selector = mainSelector || "article,main";
  // base name for all output files: <lib>.json/.txt (the index) and
  // <lib>-<page-slug>.txt (one file per page)
  const fileBase =
    libraryName.replace(/@/g, "").replace(/\//g, "-") +
    (instruction && instruction !== "single" ? "-" + instruction : "");
  const jsonFile = path.resolve(contextFolderPath, fileBase + ".json");
  const docFile = path.resolve(contextFolderPath, fileBase + ".txt");

  // Check for latest version first, the package may not exist
  const latestVersion = await checkLatestVersion(libraryName);

  if (!fs.existsSync(contextFolderPath)) {
    fs.mkdirSync(contextFolderPath, { recursive: true });
    console.log(`✔️ Context folder created at ${contextFolderPath}.`);
    console.warn(
      `ℹ️  IMPORTANT: don't forget to add the "context" folder to your ".gitignore" and ".npmignore" files!`,
    );
  }

  if (!fs.existsSync(jsonFile)) {
    fs.writeFileSync(jsonFile, JSON.stringify({ name: libraryName, version: "0.0.0" }, null, 2));
    console.log(`✔️ JSON file created for "${libraryName}"`);
  } else {
    console.log(`✔️ JSON file already exists for "${libraryName}"`);
  }
  const currentVersion = JSON.parse(await fs.promises.readFile(jsonFile, "utf-8")).version;

  if (latestVersion === currentVersion) {
    console.log(`✔️ Documentation is up to date for "${libraryName}"`);
    return;
  } else {
    console.log(
      `✔️ Updating documentation for "${libraryName}" from ${currentVersion} to ${latestVersion}...`,
    );
  }

  // 0. Remove the per-page files of the previous version (tracked in the JSON),
  //    so pages that disappeared from the new docs version don't linger.
  try {
    const previous = JSON.parse(await fs.promises.readFile(jsonFile, "utf-8"));
    for (const oldFile of previous.pages || []) {
      const oldPath = path.join(contextFolderPath, oldFile);
      if (fs.existsSync(oldPath)) {
        fs.unlinkSync(oldPath);
        console.log(`🗑️  Removed stale page file ${oldFile}`);
      }
    }
  } catch {
    // no previous page list, nothing to clean up
  }

  try {
    let allPages;

    try {
      // Fetch the main page; the same tree is used for nav extraction
      const root = await getDom(baseUrl);
      if (looksLikeShell(root)) {
        console.warn(
          "⚠️  The main page looks like a client-rendered shell: scripts are present but the served HTML has almost no text. Content pages may be unextractable without a headless browser.",
        );
      }
      const body = root.querySelector("body");
      if (body) {
        const unwanted = body.querySelectorAll(
          "img,svg,video,script,style,link,meta,noscript,iframe,canvas,audio,video,embed,object",
        );
        unwanted.forEach((el) => el.remove());
        stripAriaHidden(body);
      }

      // Get all pages using your getPages function
      allPages = instruction === "single" ? [baseUrl] : getPages(baseUrl, root, navSelector);
      console.log("> Main page:", baseUrl);
      console.log("> Total pages:", allPages?.length || 0);
    } catch (error) {
      throw new Error(`Error fetching "${libraryName}": ` + error?.message || error);
    }

    // 3.1 Deduplicate the page list and assign each page its output file:
    //     context/<lib>-<page-slug>.txt
    const seen = new Set();
    const uniquePages = [];
    for (const pageUrl of allPages || []) {
      const key = normalizeUrl(pageUrl);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      uniquePages.push(key);
    }
    const usedSlugs = new Set();
    const pageFileByUrl = new Map();
    for (const pageUrl of uniquePages) {
      const baseSlug = slugify(pageUrl);
      let slug = baseSlug;
      let counter = 2;
      while (usedSlugs.has(slug)) slug = `${baseSlug}-${counter++}`;
      usedSlugs.add(slug);
      pageFileByUrl.set(pageUrl, `${fileBase}-${slug}.txt`);
    }

    // 4. Fetch and process each page into its own .txt file
    const writtenPages = [];
    // titles already parsed in this library; some sites serve the same
    // rendered page (same title) for many different URLs, those duplicates
    // are skipped
    const seenTitles = new Set();
    for (const pageUrl of uniquePages) {
      try {
        const pageFile = pageFileByUrl.get(pageUrl);
        const root = await getDom(pageUrl);
        // 4.1 Extract content from the element matching mainSelector
        const main = queryMain(root, selector);
        if (!main) {
          if (looksLikeShell(root)) {
            console.warn(
              `⚠️  Skipping ${pageUrl}: the page looks like a client-rendered shell, there is no content in the served HTML.`,
            );
          }
          continue;
        }
        const unwanted = main.querySelectorAll(
          "img,svg,video,script,style,link,meta,noscript,iframe,canvas,audio,video,embed,object",
        );
        unwanted.forEach((el) => el.remove());
        stripAriaHidden(main);
        let pageHtml = main.innerHTML || "";

        // 4.2 Rewrite links: pages of this docs set point at their sibling
        //     .txt file, other relative links become absolute URLs
        if (pageHtml?.length) {
          const wrapper = parseHtml(`<div>${sanitizeHtml(pageHtml)}</div>`);
          const div = wrapper.querySelector("div");
          if (div) {
            // domparser supports no attribute selectors, so select all <a>
            // and filter by hand
            div.querySelectorAll("a").forEach((el) => {
              const href = el.getAttribute("href");
              if (!href?.length) return;
              let resolved;
              try {
                resolved = new URL(href, pageUrl);
              } catch {
                return;
              }
              // in-page anchors (#section) stay as they are
              if (normalizeUrl(resolved.href) === normalizeUrl(pageUrl) && href.startsWith("#")) {
                return;
              }
              const targetFile = pageFileByUrl.get(normalizeUrl(resolved.href));
              if (targetFile) {
                el.setAttribute("href", "./" + targetFile);
              } else if (href.startsWith("/")) {
                el.setAttribute("href", resolved.href);
              }
            });
            pageHtml = div.innerHTML || pageHtml;
          }
        }

        console.log("> Current page: " + pageUrl, pageHtml?.length + " characters");

        // 4.3 Skip pages whose title was already parsed for this library
        const title = (
          main.querySelector("h1")?.textContent ||
          root.querySelector("title")?.textContent ||
          ""
        )
          .replace(/\s+/g, " ")
          .trim();
        const dedupeKey = title || pageUrl;
        if (seenTitles.has(dedupeKey)) {
          console.log(`> Skipping ${pageUrl}: same title "${dedupeKey}" already parsed`);
          continue;
        }
        seenTitles.add(dedupeKey);

        // 4.4 Convert the page to text and write its file
        let pageText = "";
        try {
          const page = parsePage(pageHtml);
          pageText = page.toText({ links: "markdown" });
          // Wrap pre blocks in --- separators so code is clearly delimited
          pageText = wrapPreBlocks(page, pageText);
          // Strip footer chrome ("Last updated", "Edit this page", ...) at the end of the page
          pageText = pageText.replace(/Last updated:[\s\S]*$/g, "");
        } catch (error) {
          throw new Error(`x Error converting "${pageUrl}" to text: ` + error?.message || error);
        }
        if (!pageText.trim().length) {
          if (looksLikeShell(root)) {
            console.warn(
              `⚠️  ${pageUrl} produced no text — the page looks like a client-rendered shell, the served HTML carries nothing.`,
            );
          }
          continue;
        }
        fs.writeFileSync(path.join(contextFolderPath, pageFile), pageText.trim() + "\n", "utf-8");
        writtenPages.push({ title: title || slugify(pageUrl), url: pageUrl, file: pageFile });
      } catch (er) {
        console.error(`x ${String(er)} Skipping ${pageUrl}...`);
      }
    }
    console.log(`✔️ Documentation for "${libraryName}" successfully converted to text!`);

    // 5. Write the index file: header + one link per page file
    try {
      let index = `${libraryName}\n\nversion: ${latestVersion}\n\nlast updated: ${new Date().toISOString()}\n\n--------------------------------------------------------------------------------\n\n## Pages\n\n`;
      for (const page of writtenPages) {
        index += `- [${page.title}](./${page.file}) — ${page.url}\n`;
      }
      fs.writeFileSync(docFile, index, "utf-8");
      console.log(
        `✔️ Index for "${libraryName}" updated in ${path.basename(docFile)} (${writtenPages.length} pages)`,
      );
    } catch (error) {
      throw new Error(
        `x Error updating documentation for "${libraryName}": ` + error?.message || error,
      );
    }

    // 6. Update the JSON: version + the list of page files (used to remove
    //    stale page files on the next version update)
    fs.writeFileSync(
      jsonFile,
      JSON.stringify(
        { name: libraryName, version: latestVersion, pages: writtenPages.map((p) => p.file) },
        null,
        2,
      ),
    );
    console.log(`✔️ All tasks completed for "${libraryName}".`);
  } catch (error) {
    throw new Error(error?.message || error);
  }
}

export default fetchLibraryData;
