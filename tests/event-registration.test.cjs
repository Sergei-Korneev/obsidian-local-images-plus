/*
 * Regression guard for #145: Obsidian must own every vault/workspace listener
 * so it can dispose old-plugin handlers during unload and updates.
 */
const fs = require("fs");
const path = require("path");
const { test } = require("node:test");
const assert = require("node:assert");

const mainPath = path.join(__dirname, "..", "src", "main.ts");
const source = fs.readFileSync(mainPath, "utf8");

test("all vault and workspace listeners are registered for automatic cleanup (#145)", () => {
  const listenerPattern = /this\.app\.(vault|workspace)\.on\(\s*"([^"]+)"/g;
  const events = [];

  for (const match of source.matchAll(listenerPattern)) {
    const beforeCall = source.slice(0, match.index);
    assert.ok(
      /this\.registerEvent\(\s*$/.test(beforeCall),
      `${match[2]} listener bypasses this.registerEvent()`
    );
    events.push(match[2]);
  }

  assert.deepStrictEqual(events, [
    "create",
    "delete",
    "rename",
    "modify",
    "editor-paste",
    "editor-drop",
  ]);
});
