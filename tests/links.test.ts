import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyEdits,
  bestMatch,
  excludedPrefixes,
  extensionOf,
  isExcluded,
  isWikilink,
  linkpathOf,
  pointsAtNote,
  removalText,
  retargetLink,
  similarity,
  unresolvedWikilinks,
  LinkRef,
} from "../links";

/** A link record as Obsidian's index would give it, placed at the given offset. */
const ref = (original: string, link: string, offset: number): LinkRef => ({
  link,
  original,
  position: { start: { line: 0, offset }, end: { offset: offset + original.length } },
});

test("removing a link keeps the words a reader saw", () => {
  assert.equal(removalText("[[Meeting notes]]"), "Meeting notes");
  assert.equal(removalText("[[Old note|the plan]]"), "the plan");
  assert.equal(removalText("[[Projects/Roadmap#Q3]]"), "Projects/Roadmap#Q3");
});

test("removing an embed of a missing file removes it entirely, with no stray !", () => {
  assert.equal(removalText("![[photo.png]]"), "");
  assert.equal(removalText("![[photo.png|300]]"), "");
});

test("retargetLink keeps the heading, alias and embed marker", () => {
  assert.equal(retargetLink("[[Meting notes]]", "Meting notes", "Meeting notes"), "[[Meeting notes]]");
  assert.equal(retargetLink("[[Meting notes#Q3|plan]]", "Meting notes", "Meeting notes"), "[[Meeting notes#Q3|plan]]");
  assert.equal(retargetLink("![[Meting notes]]", "Meting notes", "Meeting notes"), "![[Meeting notes]]");
  assert.equal(retargetLink("[[Other]]", "Missing", "Meeting notes"), null);
});

test("only wikilinks are handled, and a heading link in the same note has no note part", () => {
  assert.equal(isWikilink("[[Note]]"), true);
  assert.equal(isWikilink("![[a.png]]"), true);
  assert.equal(isWikilink("[text](Note.md)"), false);
  assert.equal(linkpathOf("Folder/Note#Heading"), "Folder/Note");
  assert.equal(linkpathOf("#Heading"), "");
});

test("links to images and other files get no note suggested as a fix", () => {
  assert.equal(extensionOf("img/photo.PNG"), "png");
  assert.equal(pointsAtNote("img/photo.png"), false);
  assert.equal(pointsAtNote("Report.pdf"), false);
  assert.equal(pointsAtNote("Folder/Note"), true);
  assert.equal(pointsAtNote("Note.md"), true);
  assert.equal(pointsAtNote("v1.2 plan.md"), true);
});

test("excluded folders match whole folder names only", () => {
  const prefixes = excludedPrefixes(" Templates , /Archive/Old/ ,");
  assert.deepEqual(prefixes, ["Templates/", "Archive/Old/"]);
  assert.equal(isExcluded("Templates/Daily.md", prefixes), true);
  assert.equal(isExcluded("Templates2/Daily.md", prefixes), false);
  assert.equal(isExcluded("Archive/Old/a.md", prefixes), true);
});

test("bestMatch suggests the closest note above the threshold", () => {
  assert.equal(bestMatch("meting notes", ["Meeting notes", "Recipes"], 0.6, true)?.name, "Meeting notes");
  assert.equal(bestMatch("zzz", ["Meeting notes"], 0.6, true), null);
  assert.equal(similarity("abc", "abc"), 1);
});

test("applyEdits changes only the scanned occurrence and skips text that changed", () => {
  const text = "See [[Gone]] and [[Gone]] again.";
  const second = text.lastIndexOf("[[Gone]]");
  const one = applyEdits(text, [{ start: second, end: second + 8, expected: "[[Gone]]", replacement: "Gone" }]);
  assert.deepEqual(one, { text: "See [[Gone]] and Gone again.", applied: 1 });
  const stale = applyEdits(text, [{ start: 0, end: 8, expected: "[[Gone]]", replacement: "x" }]);
  assert.equal(stale.applied, 0);
});

test("only links Obsidian can't resolve are broken: images and subfolder notes are fine", () => {
  // Stands in for Obsidian's link resolution: these targets lead to files in the vault.
  const existing = new Set(["photo.png", "Sub/Note", "Report.pdf"]);
  const refs = [
    ref("![[photo.png]]", "photo.png", 0),
    ref("[[Sub/Note]]", "Sub/Note", 20),
    ref("[[Report.pdf]]", "Report.pdf", 40),
    ref("[[Gone]]", "Gone", 60),
    ref("[[#Heading]]", "#Heading", 80),
    ref("[[My alias]]", "My alias", 100),
    ref("[md](Gone.md)", "Gone.md", 120),
  ];
  const broken = unresolvedWikilinks(refs, (p) => existing.has(p), (t) => t === "My alias");
  assert.deepEqual(
    broken.map((b) => b.target),
    ["Gone"]
  );
});

test("a note name with a dot still gets a suggestion", () => {
  assert.equal(pointsAtNote("Project.v2"), true);
  assert.equal(pointsAtNote("Meeting 2026.12.30"), true);
  assert.equal(pointsAtNote("Board.canvas"), false);
  assert.equal(bestMatch("Projet.v2", ["Project.v2", "Recipes"], 0.6, true)?.name, "Project.v2");
});

test("note names with emoji compare by character", () => {
  assert.equal(similarity("🚀 Launch plan", "🚀 Launch plan"), 1);
  const score = similarity("🚀 Lanch plan", "🚀 Launch plan");
  assert.ok(Number.isFinite(score) && score > 0.9, `score was ${score}`);
  assert.equal(bestMatch("🚀 Lanch plan", ["🚀 Launch plan"], 0.6, true)?.name, "🚀 Launch plan");
});
