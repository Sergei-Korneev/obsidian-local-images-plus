## Improvements

- **Context menu wording**: the action is now called **Download this file** instead of **Download this image**, reflecting support for non-image attachments. The related setting, README, and all 15 translations were updated.

## Fixes

- **Attachment links after note rename**: links are now updated when a note and its `${notename}` attachment folder are renamed.
- Wikilinks, Markdown links, URI-encoded paths, and angle-bracket links containing spaces are supported.
- The note is read from the current vault contents and saved with an awaited write, preventing the folder rename from completing without updating the note.
- Old and new attachment paths are generated independently from the folder template, including templates whose static prefix contains the old note name.

## Tests

- Added regression coverage for attachment directory templates and link replacement after note renames.
- All **70 automated tests** pass.

**Full changelog**: https://github.com/Sergei-Korneev/obsidian-local-images-plus/compare/0.20.6...0.20.7
