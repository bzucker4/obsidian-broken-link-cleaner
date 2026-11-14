# Broken Link Cleaner

Find broken `[[wikilinks]]` in your vault and remove them after review.

[![Sponsor](https://img.shields.io/badge/sponsor-30363D?style=for-the-badge&logo=GitHub-Sponsors&logoColor=%23EA4AAA)](https://github.com/sponsors/bzucker4)

## Features

- Command and ribbon icon: **Find broken links**
- Command: **Find broken links in current note**
- Scans markdown files for wikilinks that don't match any note
- Review modal with checkboxes showing the link and its location
- Auto-fix: suggests the closest matching note and replaces the link
- High-confidence auto-fix button (default 80%+)
- Respects frontmatter aliases as valid targets
- Remove selected broken links in one click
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
