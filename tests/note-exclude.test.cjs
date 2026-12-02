const { execSync } = require("child_process");
const path = require("path");
const { test, describe } = require("node:test");
const assert = require("node:assert");

execSync(
  "npx tsc src/noteExclude.ts --outDir tests/.build --module commonjs --target es2020 --skipLibCheck",
  { cwd: path.join(__dirname, ".."), stdio: "pipe" }
);
const { isNoteExcluded } = require("./.build/noteExclude.js");

describe("frontmatter note exclude", () => {
  test("boolean true excludes the note", () => {
    assert.strictEqual(
      isNoteExcluded({ "lip-exclude": true }, "lip-exclude"),
      true
    );
  });

  test("string true and yes exclude the note", () => {
    assert.strictEqual(
      isNoteExcluded({ "lip-exclude": "true" }, "lip-exclude"),
      true
    );
    assert.strictEqual(
      isNoteExcluded({ "lip-exclude": "yes" }, "lip-exclude"),
      true
    );
  });

  test("false, missing key, and empty property name do not exclude", () => {
    assert.strictEqual(
      isNoteExcluded({ "lip-exclude": false }, "lip-exclude"),
      false
    );
    assert.strictEqual(
      isNoteExcluded({ "lip-exclude": "false" }, "lip-exclude"),
      false
    );
    assert.strictEqual(isNoteExcluded({}, "lip-exclude"), false);
    assert.strictEqual(isNoteExcluded({ "lip-exclude": true }, "  "), false);
  });

  test("property name is matched case-insensitively", () => {
    assert.strictEqual(
      isNoteExcluded({ "lip-exclude": true }, "LIP-Exclude"),
      true
    );
  });
});
