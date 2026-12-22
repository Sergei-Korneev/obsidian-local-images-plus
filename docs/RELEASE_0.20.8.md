## Fixes

- Vault and workspace listeners are now automatically removed on plugin unload. This prevents the previous plugin instance from continuing to run after an update or reload ([#145](https://github.com/Sergei-Korneev/obsidian-local-images-plus/issues/145)).

**Important:** restart Obsidian once after installing this version to remove listeners left by older versions.

**Full changelog**: https://github.com/Sergei-Korneev/obsidian-local-images-plus/compare/0.20.6...0.20.8
