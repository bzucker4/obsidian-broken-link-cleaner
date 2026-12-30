// Pure helpers for finding, fixing and removing broken wikilinks. No Obsidian imports, so they can be unit tested in Node.

/** True for links written as wikilinks or wikilink embeds: "[[Note]]" or "![[image.png]]". */
export const isWikilink = (original: string): boolean => original.startsWith("[[") || original.startsWith("![[");

/** True for embeds: "![[image.png]]". */
export const isEmbed = (original: string): boolean => original.startsWith("![[");

/** The note or file part of a link target: "Folder/Note" for "Folder/Note#Heading". Empty for "#Heading" in the same note. */
export const linkpathOf = (link: string): string => link.split("#")[0].trim();

/** The file extension of a link path, lowercased, or "" when there is none: "png" for "img/a.png". */
export function extensionOf(linkpath: string): string {
  const name = linkpath.split("/").pop() ?? "";
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/**
 * Extensions of files that are not notes: images, audio, video, PDFs, canvases, bases and common office or archive files.
 * Anything else after a dot, like "v2" in "Project.v2", is treated as part of a note's name.
 */
const NON_NOTE_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "gif", "bmp", "svg", "webp", "avif", "heic", "tif", "tiff", "ico",
  "mp3", "wav", "m4a", "ogg", "flac", "aac", "3gp",
  "mp4", "webm", "ogv", "mov", "mkv", "avi",
  "pdf", "canvas", "base", "excalidraw",
  "doc", "docx", "xls", "xlsx", "ppt", "pptx", "csv", "zip",
]);

/** True when a link points at a note, so another note's name makes sense as a fix. Links to images, PDFs and other files don't. */
export const pointsAtNote = (linkpath: string): boolean => !NON_NOTE_EXTENSIONS.has(extensionOf(linkpath));

const prefixOf = (original: string): string => (isEmbed(original) ? "![[" : "[[");

/** The characters that close a wikilink. */
const WIKILINK_CLOSE = "]]";

/** The text inside the brackets: "Note|alias" for "[[Note|alias]]". */
const innerText = (original: string): string => original.slice(prefixOf(original).length, original.length - WIKILINK_CLOSE.length);

/**
 * What a broken link becomes when it is removed. A wikilink keeps the words a reader saw, its alias if it has one,
 * and loses only the brackets. An embed shows nothing readable, so it is removed entirely.
 */
export function removalText(original: string): string {
  if (isEmbed(original)) return "";
  const inner = innerText(original);
  const bar = inner.indexOf("|");
  return (bar < 0 ? inner : inner.slice(bar + 1)).trim();
}

/**
 * Point a wikilink at a different note, keeping its heading, alias and embed marker.
 * Returns null when the link path can't be found in the link text.
 */
export function retargetLink(original: string, linkpath: string, newTarget: string): string | null {
  const prefix = prefixOf(original);
  const at = original.indexOf(linkpath, prefix.length);
  return at < 0 ? null : original.slice(0, at) + newTarget + original.slice(at + linkpath.length);
}

// Slashes at either end of a folder path: matches the slashes in "/Templates/", rejects "Templates/Daily".
// https://regex101.com/?regex=%5E%5C%2F%2B%7C%5C%2F%2B%24&flags=g&testString=%2FTemplates%2F
const EDGE_SLASHES = /^\/+|\/+$/g;

/** Parse the excluded-folders setting into folder prefixes that end in "/", so "Templates" doesn't also exclude "Templates2". */
export function excludedPrefixes(setting: string): string[] {
  return setting
    .split(",")
    .map((f) => f.trim().replace(EDGE_SLASHES, ""))
    .filter((f) => f !== "")
    .map((f) => `${f}/`);
}

export const isExcluded = (path: string, prefixes: readonly string[]): boolean => prefixes.some((p) => path.startsWith(p));

/** Levenshtein edit distance, computed one row at a time. */
export function levenshtein(a: string, b: string): number {
  // Count characters, not UTF-16 units, so names with emoji compare correctly.
  const charsB = [...b];
  const first = Array.from({ length: charsB.length + 1 }, (_v, j) => j);
  const last = [...a].reduce<number[]>(
    (prev, charA, i) =>
      charsB.reduce<number[]>(
        (row, charB, j) => [...row, Math.min(prev[j + 1] + 1, row[j] + 1, prev[j] + (charA === charB ? 0 : 1))],
        [i + 1]
      ),
    first
  );
  return last[charsB.length];
}

/** Similarity from 0 (nothing alike) to 1 (identical). */
export function similarity(a: string, b: string): number {
  if (a === b) return 1;
  const longest = Math.max([...a].length, [...b].length);
  return longest === 0 ? 1 : (longest - levenshtein(a, b)) / longest;
}

/** The note name most like the target, if any reaches the threshold. */
export function bestMatch(
  target: string,
  names: readonly string[],
  threshold: number,
  ignoreCase: boolean
): { name: string; score: number } | null {
  const fold = (text: string) => (ignoreCase ? text.toLowerCase() : text);
  return names
    .map((name) => ({ name, score: similarity(fold(target), fold(name)) }))
    .filter((m) => m.score >= threshold)
    .reduce<{ name: string; score: number } | null>((best, m) => (best === null || m.score > best.score ? m : best), null);
}

/** The parts of an Obsidian link record the scan needs. */
export interface LinkRef {
  link: string;
  original: string;
  position: { start: { line: number; offset: number }; end: { offset: number } };
}

/**
 * The wikilinks among a note's link records that resolve to nothing. `resolves` asks Obsidian whether a link path
 * leads to a file from this note, so images, PDFs and notes in subfolders count as working. `isAlias` says whether
 * a target is some note's alias.
 */
export function unresolvedWikilinks(
  refs: readonly LinkRef[],
  resolves: (linkpath: string) => boolean,
  isAlias: (target: string) => boolean
): { ref: LinkRef; target: string }[] {
  return refs
    .filter((ref) => isWikilink(ref.original))
    .map((ref) => ({ ref, target: linkpathOf(ref.link) }))
    .filter(({ target }) => target !== "" && !isAlias(target) && !resolves(target))
    .sort((x, y) => x.ref.position.start.offset - y.ref.position.start.offset);
}

export interface Edit {
  start: number;
  end: number;
  expected: string;
  replacement: string;
}

/**
 * Apply several edits to one file, from the end backwards so earlier offsets stay valid.
 * An edit whose text no longer matches what was scanned is skipped. Returns the new text and how many edits applied.
 */
export function applyEdits(data: string, edits: readonly Edit[]): { text: string; applied: number } {
  return [...edits]
    .sort((a, b) => b.start - a.start)
    .reduce(
      (acc, edit) =>
        acc.text.slice(edit.start, edit.end) === edit.expected
          ? { text: acc.text.slice(0, edit.start) + edit.replacement + acc.text.slice(edit.end), applied: acc.applied + 1 }
          : acc,
      { text: data, applied: 0 }
    );
}
