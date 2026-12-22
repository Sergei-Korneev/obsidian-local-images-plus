/* Tests for attachment path updates after a note rename. */
const { execSync } = require("child_process");
const path = require("path");
const { test, describe } = require("node:test");
const assert = require("node:assert");

execSync(
  "npx tsc src/noteRename.ts --outDir tests/.build --module commonjs --target es2020 --skipLibCheck",
  { cwd: path.join(__dirname, ".."), stdio: "pipe" }
);
const {
  attachmentDirForNote,
  replaceAttachmentFolderInLinks,
} = require("./.build/noteRename.js");

describe("attachment directory names after note rename", () => {
  test("renders old and new names from the template independently", () => {
    const template = "_resources/${notename}";
    assert.strictEqual(attachmentDirForNote(template, "old note"), "_resources/old note");
    assert.strictEqual(attachmentDirForNote(template, "new note"), "_resources/new note");
  });

  test("does not replace the old note name in a static path prefix", () => {
    const template = "old-assets/${notename}";
    assert.strictEqual(attachmentDirForNote(template, "old"), "old-assets/old");
    assert.strictEqual(attachmentDirForNote(template, "new"), "old-assets/new");
  });
});

describe("attachment links after note rename", () => {
  test("updates wikilink embeds and preserves captions and sizes", () => {
    const content = "![[_resources/old/image.png|300]] and [[_resources/old/document.pdf|file]]";
    const updated = replaceAttachmentFolderInLinks(
      content,
      "_resources/old",
      "_resources/new"
    );
    assert.strictEqual(
      updated,
      "![[_resources/new/image.png|300]] and [[_resources/new/document.pdf|file]]"
    );
  });

  test("updates Markdown links with URI-encoded paths", () => {
    const content = "![](_resources/old%20note/image%20one.png)";
    const updated = replaceAttachmentFolderInLinks(
      content,
      "_resources/old note",
      "_resources/new note"
    );
    assert.strictEqual(updated, "![](_resources/new%20note/image%20one.png)");
  });

  test("updates Markdown links with angle brackets and unencoded spaces", () => {
    const content = "![alt](<_resources/old note/image one.png>)";
    const updated = replaceAttachmentFolderInLinks(
      content,
      "_resources/old note",
      "_resources/new note"
    );
    assert.strictEqual(updated, "![alt](<_resources/new note/image one.png>)");
  });

  test("updates every attachment link in the note", () => {
    const content = [
      "![[_resources/old/a.png]]",
      "![](_resources/old/b.png)",
      "![](<_resources/old/c.png>)",
    ].join("\n");
    const updated = replaceAttachmentFolderInLinks(
      content,
      "_resources/old",
      "_resources/new"
    );
    assert.strictEqual(updated.match(/_resources\/new/g).length, 3);
    assert.ok(!updated.includes("_resources/old"));
  });

  test("does not change unrelated text or other attachment folders", () => {
    const content = "old note name\n![[_resources/other/image.png]]";
    const updated = replaceAttachmentFolderInLinks(
      content,
      "_resources/old",
      "_resources/new"
    );
    assert.strictEqual(updated, content);
  });

  test("returns content unchanged when the directory is unchanged", () => {
    const content = "![[_resources/note/image.png]]";
    assert.strictEqual(
      replaceAttachmentFolderInLinks(content, "_resources/note", "_resources/note"),
      content
    );
  });
});
