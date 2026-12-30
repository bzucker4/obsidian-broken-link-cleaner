import {
  App,
  MarkdownView,
  Modal,
  Notice,
  Plugin,
  PluginSettingTab,
  Setting,
  TFile,
} from "obsidian";
import {
  Edit,
  applyEdits,
  bestMatch,
  excludedPrefixes,
  isExcluded,
  pointsAtNote,
  removalText,
  retargetLink,
  unresolvedWikilinks,
} from "./links";

interface CleanerSettings {
  excludeFolders: string;
  ignoreCase: boolean;
  autoFixThreshold: number;
  highConfidenceThreshold: number;
  respectAliases: boolean;
}

const DEFAULT_SETTINGS: CleanerSettings = {
  excludeFolders: "",
  ignoreCase: true,
  autoFixThreshold: 0.6,
  highConfidenceThreshold: 0.8,
  respectAliases: true,
};

interface BrokenLink {
  file: TFile;
  raw: string;
  target: string;
  line: number;
  /** Where the link sits in the note, so only this occurrence is changed. */
  start: number;
  end: number;
  suggestion?: string;
  score?: number;
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export default class BrokenLinkCleaner extends Plugin {
  settings: CleanerSettings = DEFAULT_SETTINGS;

  async onload() {
    await this.loadSettings();

    this.addCommand({
      id: "find-broken-links",
      name: "Find broken links",
      callback: () => void this.findBroken(),
    });

    this.addCommand({
      id: "find-broken-links-current",
      name: "Find broken links in current note",
      callback: () => void this.findBrokenCurrent(),
    });

    this.addRibbonIcon("unlink", "Find broken links", () => void this.findBroken());

    this.addSettingTab(new CleanerSettingTab(this.app, this));
  }

  async findBroken() {
    new Notice("Scanning for broken links…");
    const broken = await this.scan();
    if (broken.length === 0) {
      new Notice("No broken links found");
      return;
    }
    new ReviewModal(this.app, this, broken).open();
  }

  async findBrokenCurrent() {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView);
    const file = view?.file;
    if (!file) {
      new Notice("Open a markdown note first");
      return;
    }
    new Notice("Scanning current note…");
    const broken = await this.scan([file]);
    if (broken.length === 0) {
      new Notice("No broken links in current note");
      return;
    }
    new ReviewModal(this.app, this, broken).open();
  }

  /**
   * Broken wikilinks in the given notes, read from Obsidian's link index so that links inside code blocks are ignored,
   * and resolved the way Obsidian resolves them, so links to images, PDFs and notes in subfolders count as working.
   */
  async scan(onlyFiles?: TFile[]): Promise<BrokenLink[]> {
    const prefixes = excludedPrefixes(this.settings.excludeFolders);
    const allFiles = this.app.vault.getMarkdownFiles().filter((f) => !isExcluded(f.path, prefixes));
    const files = onlyFiles ?? allFiles;
    const names = allFiles.map((f) => f.basename);
    const aliasSet = this.settings.respectAliases ? await this.collectAliases(allFiles) : new Set<string>();
    const fold = (text: string) => (this.settings.ignoreCase ? text.toLowerCase() : text);

    return files.flatMap((file) => {
      const cache = this.app.metadataCache.getFileCache(file);
      const refs = [...(cache?.links ?? []), ...(cache?.embeds ?? [])];
      return unresolvedWikilinks(
        refs,
        (linkpath) => this.app.metadataCache.getFirstLinkpathDest(linkpath, file.path) !== null,
        (target) => aliasSet.has(fold(target))
      ).map(({ ref, target }): BrokenLink => {
          const match = pointsAtNote(target)
            ? bestMatch(target, names, this.settings.autoFixThreshold, this.settings.ignoreCase)
            : null;
          return {
            file,
            raw: ref.original,
            target,
            line: ref.position.start.line + 1,
            start: ref.position.start.offset,
            end: ref.position.end.offset,
            suggestion: match?.name,
            score: match?.score,
          };
        });
    });
  }

  private async collectAliases(files: TFile[]): Promise<Set<string>> {
    const aliases = files.flatMap((file) => {
      const raw: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.aliases;
      if (!raw) return [];
      return (Array.isArray(raw) ? raw : [raw]).map((a) => String(a).trim()).filter((a) => a !== "");
    });
    return new Set(aliases.map((a) => (this.settings.ignoreCase ? a.toLowerCase() : a)));
  }

  /** Write the edits note by note. Links whose text changed since the scan are left alone and counted as skipped. */
  private async applyToNotes(items: { link: BrokenLink; replacement: string }[]): Promise<{ applied: number; skipped: number }> {
    const byFile = items.reduce(
      (map, item) => map.set(item.link.file, [...(map.get(item.link.file) ?? []), item]),
      new Map<TFile, { link: BrokenLink; replacement: string }[]>()
    );
    const counts = await Promise.all(
      [...byFile.entries()].map(async ([file, fileItems]) => {
        const edits: Edit[] = fileItems.map(({ link, replacement }) => ({
          start: link.start,
          end: link.end,
          expected: link.raw,
          replacement,
        }));
        let applied = 0;
        await this.app.vault.process(file, (data) => {
          const result = applyEdits(data, edits);
          applied = result.applied;
          return result.text;
        });
        return applied;
      })
    );
    const applied = counts.reduce((sum, n) => sum + n, 0);
    return { applied, skipped: items.length - applied };
  }

  private report(verb: string, result: { applied: number; skipped: number }) {
    const changed = result.skipped === 0 ? "" : ` ${plural(result.skipped, "link")} changed since the scan, so run it again.`;
    new Notice(`${verb} ${plural(result.applied, "link")}.${changed}`);
  }

  async fixLinks(items: BrokenLink[]) {
    const fixes = items.flatMap((link) => {
      const replacement = link.suggestion ? retargetLink(link.raw, link.target, link.suggestion) : null;
      return replacement === null ? [] : [{ link, replacement }];
    });
    if (fixes.length === 0) {
      new Notice("No fixable links selected");
      return;
    }
    this.report("Fixed", await this.applyToNotes(fixes));
  }

  /** Take the brackets off each link and keep its words. Embeds of missing files are removed entirely. */
  async removeLinks(items: BrokenLink[]) {
    this.report("Removed", await this.applyToNotes(items.map((link) => ({ link, replacement: removalText(link.raw) }))));
  }

  async loadSettings() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
  }

  async saveSettings() {
    await this.saveData(this.settings);
  }
}

class ReviewModal extends Modal {
  constructor(app: App, private plugin: BrokenLinkCleaner, private links: BrokenLink[]) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("broken-link-modal");
    contentEl.createEl("h2", { text: "Broken links", cls: "modal-title" });
    const fixable = this.links.filter((l) => l.suggestion).length;
    contentEl.createEl("p", {
      text: `${this.links.length} broken · ${fixable} can be auto-fixed`,
    });

    const checks: Array<{ item: BrokenLink; selected: boolean }> = [];

    for (const link of this.links) {
      const row = contentEl.createDiv({ cls: "link-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      const label = row.createEl("label");
      label.createEl("div", { text: link.raw });
      const suggestionText = link.suggestion
        ? `→ ${link.suggestion} (${Math.round((link.score || 0) * 100)}%)`
        : "No close match";
      label.createEl("div", {
        text: `${link.file.basename}:${link.line} ${suggestionText}`,
        cls: "link-target",
      });
      label.prepend(cb);
      checks.push({ item: link, selected: true });
      cb.onchange = () => {
        const idx = checks.findIndex((c) => c.item === link);
        if (idx >= 0) checks[idx].selected = cb.checked;
      };
    }

    const buttonRow = contentEl.createDiv({ cls: "modal-button-row" });

    const highBtn = buttonRow.createEl("button", { text: "Fix high-confidence" });
    highBtn.onclick = () => {
      const threshold = this.plugin.settings.highConfidenceThreshold;
      const selected = checks
        .filter((c) => c.selected && (c.item.score || 0) >= threshold)
        .map((c) => c.item);
      void this.plugin.fixLinks(selected);
      this.close();
    };

    const fixBtn = buttonRow.createEl("button", { text: "Fix selected" });
    fixBtn.onclick = () => {
      const selected = checks.filter((c) => c.selected).map((c) => c.item);
      void this.plugin.fixLinks(selected);
      this.close();
    };

    const removeBtn = buttonRow.createEl("button", { text: "Remove selected" });
    removeBtn.onclick = () => {
      const selected = checks.filter((c) => c.selected).map((c) => c.item);
      if (selected.length === 0) {
        new Notice("No links selected");
        return;
      }
      new ConfirmRemoveModal(this.app, selected, () => {
        void this.plugin.removeLinks(selected);
        this.close();
      }).open();
    };

    const cancelBtn = buttonRow.createEl("button", { text: "Cancel" });
    cancelBtn.onclick = () => this.close();
  }

  onClose() {
    this.contentEl.empty();
  }
}

/** Asks before removing links, and says what removing does. */
class ConfirmRemoveModal extends Modal {
  constructor(app: App, private links: BrokenLink[], private onConfirm: () => void) {
    super(app);
  }

  onOpen() {
    const { contentEl } = this;
    const embeds = this.links.filter((l) => removalText(l.raw) === "").length;
    this.titleEl.setText(`Remove ${plural(this.links.length, "broken link")}?`);
    contentEl.createEl("p", {
      text: "Each link loses its brackets and keeps its words, so [[Old note|the plan]] becomes the plan.",
    });
    if (embeds > 0) {
      contentEl.createEl("p", { text: `${plural(embeds, "embed")} of a missing file will be removed entirely.` });
    }
    new Setting(contentEl)
      .addButton((btn) => btn.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((btn) =>
        btn
          .setButtonText("Remove")
          .setWarning()
          .onClick(() => {
            this.close();
            this.onConfirm();
          })
      );
  }

  onClose() {
    this.contentEl.empty();
  }
}

class CleanerSettingTab extends PluginSettingTab {
  constructor(app: App, private plugin: BrokenLinkCleaner) {
    super(app, plugin);
  }

  display(): void {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl)
      .setName("Ignore case")
      .setDesc("Match note names case-insensitively")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.ignoreCase).onChange(async (v) => {
          this.plugin.settings.ignoreCase = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Respect aliases")
      .setDesc("Treat frontmatter aliases as valid link targets")
      .addToggle((t) =>
        t.setValue(this.plugin.settings.respectAliases).onChange(async (v) => {
          this.plugin.settings.respectAliases = v;
          await this.plugin.saveSettings();
        })
      );

    new Setting(containerEl)
      .setName("Auto-fix threshold")
      .setDesc("Minimum similarity (0–1) to suggest a fix")
      .addSlider((s) =>
        s
          .setLimits(0.3, 0.9, 0.05)
          .setValue(this.plugin.settings.autoFixThreshold)
          .onChange(async (v) => {
            this.plugin.settings.autoFixThreshold = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("High-confidence threshold")
      .setDesc("Minimum score for the Fix high-confidence button")
      .addSlider((s) =>
        s
          .setLimits(0.5, 0.95, 0.05)
          .setValue(this.plugin.settings.highConfidenceThreshold)
          .onChange(async (v) => {
            this.plugin.settings.highConfidenceThreshold = v;
            await this.plugin.saveSettings();
          })
      );

    new Setting(containerEl)
      .setName("Exclude folders")
      .setDesc("Comma-separated folder paths to skip")
      .addText((text) =>
        text
          .setPlaceholder("Templates, Archive")
          .setValue(this.plugin.settings.excludeFolders)
          .onChange(async (value) => {
            this.plugin.settings.excludeFolders = value;
            await this.plugin.saveSettings();
          })
      );
  }
}
