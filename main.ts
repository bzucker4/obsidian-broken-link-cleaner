import {
  App,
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
}

const DEFAULT_SETTINGS: CleanerSettings = {
  excludeFolders: "",
  ignoreCase: true,
};

interface BrokenLink {
  file: TFile;
  raw: string;
  target: string;
  line: number;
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

  async scan(): Promise<BrokenLink[]> {
    const files = this.app.vault.getMarkdownFiles().filter((f) => !this.isExcluded(f.path));
    const names = new Set(
      files.map((f) => (this.settings.ignoreCase ? f.basename.toLowerCase() : f.basename))
    );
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
          if (!names.has(key) && !this.existsAsPath(target)) {
            results.push({ file, raw: match[0], target, line: i + 1 });
          }
        }
      }
    }
    return results;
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
    contentEl.createEl("p", { text: `${this.links.length} broken link${this.links.length > 1 ? "s" : ""} found.` });

    const checks: Array<{ item: BrokenLink; selected: boolean }> = [];

    for (const link of this.links) {
      const row = contentEl.createDiv({ cls: "link-row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = true;
      const label = row.createEl("label");
      label.createEl("div", { text: link.raw });
      label.createEl("div", {
        text: `${link.file.basename}:${link.line} → ${link.target}`,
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
