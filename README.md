# Broken Link Cleaner

Find broken `[[wikilinks]]` in your vault and fix or unlink them after review.

[![Sponsor](https://img.shields.io/badge/sponsor-30363D?style=for-the-badge&logo=GitHub-Sponsors&logoColor=%23EA4AAA)](https://github.com/sponsors/bzucker4)

## Features

- Command and ribbon icon: **Find broken links**
- Command: **Find broken links in current note**
- Finds wikilinks that Obsidian can't resolve. Links to images, PDFs and notes in subfolders count as working, and links inside code blocks are ignored
- Review modal with checkboxes showing the link and its location
- Auto-fix: suggests the closest matching note and replaces the link
- High-confidence auto-fix button (default 80%+)
- Respects frontmatter aliases as valid targets
- Remove selected broken links after a confirmation: each link keeps its words and loses only its brackets, and embeds of missing files are removed
- Ignore case and exclude folders

## Setup

1. Build: `npm install && npm run build`
2. Copy the folder into `.obsidian/plugins/`
3. Enable the plugin
4. Use the command or ribbon icon to scan

## Privacy

Everything runs locally. No network requests.

## License

MIT
