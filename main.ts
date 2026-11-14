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
  suggestion?: string;
  score?: number;
}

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

  async scan(onlyFiles?: TFile[]): Promise<BrokenLink[]> {
    const allFiles = this.app.vault.getMarkdownFiles().filter((f) => !this.isExcluded(f.path));
    const files = onlyFiles || allFiles;
    const names = allFiles.map((f) => f.basename);
    const nameSet = new Set(
      names.map((n) => (this.settings.ignoreCase ? n.toLowerCase() : n))
    );
    const aliasSet = this.settings.respectAliases ? await this.collectAliases(allFiles) : new Set<string>();
    const results: BrokenLink[] = [];
    const linkRe = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;

    for (const file of files) {
      const content = await this.app.vault.cachedRead(file);
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        let match: RegExpExecArray | null;
        linkRe.lastIndex = 0;
        while ((match = linkRe.exec(lines[i])) !== null) {
          const target = match[1].trim();
          const key = this.settings.ignoreCase ? target.toLowerCase() : target;
          if (!nameSet.has(key) && !aliasSet.has(key) && !this.existsAsPath(target)) {
            const suggestion = this.bestMatch(target, names);
            results.push({
              file,
              raw: match[0],
              target,
              line: i + 1,
              suggestion: suggestion?.name,
              score: suggestion?.score,
            });
          }
        }
      }
    }
    return results;
  }

  private async collectAliases(files: TFile[]): Promise<Set<string>> {
    const aliases = new Set<string>();
    for (const file of files) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = cache?.frontmatter;
      const raw = fm?.aliases;
      if (!raw) continue;
      const list = Array.isArray(raw) ? raw : [raw];
      for (const a of list) {
        const s = String(a).trim();
        if (s) aliases.add(this.settings.ignoreCase ? s.toLowerCase() : s);
      }
    }
    return aliases;
  }

  private bestMatch(target: string, names: string[]): { name: string; score: number } | null {
    let best: { name: string; score: number } | null = null;
    const t = this.settings.ignoreCase ? target.toLowerCase() : target;
    for (const name of names) {
      const n = this.settings.ignoreCase ? name.toLowerCase() : name;
      const score = this.similarity(t, n);
      if (score >= this.settings.autoFixThreshold && (!best || score > best.score)) {
        best = { name, score };
      }
    }
    return best;
  }

  private similarity(a: string, b: string): number {
    if (a === b) return 1;
    const longer = a.length > b.length ? a : b;
    const shorter = a.length > b.length ? b : a;
    if (longer.length === 0) return 1;
    const dist = this.levenshtein(longer, shorter);
    return (longer.length - dist) / longer.length;
  }

  private levenshtein(a: string, b: string): number {
    const m = a.length;
    const n = b.length;
    const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      }
    }
    return dp[m][n];
  }

  private existsAsPath(target: string): boolean {
    const path = target.endsWith(".md") ? target : `${target}.md`;
    return !!this.app.vault.getAbstractFileByPath(path);
  }

  private isExcluded(path: string): boolean {
    const folders = this.settings.excludeFolders
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    return folders.some((f) => path.startsWith(f));
  }

  async fixLinks(items: BrokenLink[]) {
    const fixable = items.filter((i) => i.suggestion);
    if (fixable.length === 0) {
      new Notice("No fixable links selected");
      return;
    }
    const byFile = new Map<string, BrokenLink[]>();
    for (const item of fixable) {
      const list = byFile.get(item.file.path) || [];
      list.push(item);
      byFile.set(item.file.path, list);
    }
    for (const [path, links] of byFile) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      let content = await this.app.vault.read(file);
      for (const link of links) {
        const fixed = link.raw.replace(link.target, link.suggestion || link.target);
        content = content.split(link.raw).join(fixed);
      }
      await this.app.vault.modify(file, content);
    }
    new Notice(`Fixed ${fixable.length} link${fixable.length > 1 ? "s" : ""}`);
  }

  async removeLinks(items: BrokenLink[]) {
    const byFile = new Map<string, BrokenLink[]>();
    for (const item of items) {
      const list = byFile.get(item.file.path) || [];
      list.push(item);
      byFile.set(item.file.path, list);
    }
    for (const [path, links] of byFile) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      let content = await this.app.vault.read(file);
      for (const link of links) {
        content = content.split(link.raw).join("");
      }
      await this.app.vault.modify(file, content);
    }
    new Notice(`Removed ${items.length} broken link${items.length > 1 ? "s" : ""}`);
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
      void this.plugin.removeLinks(selected);
      this.close();
    };

    const cancelBtn = buttonRow.createEl("button", { text: "Cancel" });
    cancelBtn.onclick = () => this.close();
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
