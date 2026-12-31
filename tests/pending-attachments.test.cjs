/*
 * Tests for lazy attachment folder creation during timer-based local attachment
 * processing (prevents empty attachment folders for notes without new images).
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const { test, describe } = require("node:test");
const assert = require("node:assert");

execSync(
  "npx tsc src/pendingAttachments.ts --outDir tests/.build --module commonjs --target es2020 --skipLibCheck",
  { cwd: path.join(__dirname, ".."), stdio: "pipe" }
);
const { collectPendingNewAttachments } = require("./.build/pendingAttachments.js");

const mainSource = fs.readFileSync(
  path.join(__dirname, "..", "src", "main.ts"),
  "utf8"
);

describe("collectPendingNewAttachments", () => {
  test("returns empty when note has no embeds", () => {
    assert.deepStrictEqual(
      collectPendingNewAttachments(
        undefined,
        "notes/Attachments",
        ["notes/Attachments/pasted.png"],
        []
      ),
      []
    );
    assert.deepStrictEqual(
      collectPendingNewAttachments(
        [],
        "notes/Attachments",
        ["notes/Attachments/pasted.png"],
        []
      ),
      []
    );
  });

  test("returns empty when no new files were created", () => {
    const embeds = [{ link: "existing.png", original: "![[existing.png]]" }];
    assert.deepStrictEqual(
      collectPendingNewAttachments(embeds, "notes/Attachments", [], []),
      []
    );
  });

  test("ignores non-image embeds and embeds from other folders", () => {
    const embeds = [
      { link: "Other Note", original: "![[Other Note]]" },
      { link: "other/Attachments/pic.png", original: "![[other/Attachments/pic.png]]" },
    ];
    assert.deepStrictEqual(
      collectPendingNewAttachments(
        embeds,
        "notes/Attachments",
        ["other/Attachments/pic.png"],
        []
      ),
      []
    );
  });

  test("matches newly created attachments in relative attachment folder", () => {
    const embeds = [
      { link: "Pasted image 1.png", original: "![[Pasted image 1.png]]" },
      {
        link: "./Attachments/Pasted image 2.png",
        original: "![[./Attachments/Pasted image 2.png]]",
      },
      {
        link: "notes/Attachments/Pasted image 3.png",
        original: "![[notes/Attachments/Pasted image 3.png]]",
      },
      { link: "old.png", original: "![[old.png]]" },
    ];
    const pending = collectPendingNewAttachments(
      embeds,
      "notes/Attachments",
      [
        "notes/Attachments/Pasted image 1.png",
        "notes/Attachments/Pasted image 2.png",
        "notes/Attachments/Pasted image 3.png",
      ],
      []
    );

    assert.deepStrictEqual(
      pending.map((item) => item.oldpath),
      [
        "notes/Attachments/Pasted image 1.png",
        "notes/Attachments/Pasted image 2.png",
        "notes/Attachments/Pasted image 3.png",
      ]
    );
  });

  test("matches newly created attachments when obsmdir is vault root", () => {
    const embeds = [{ link: "root.png", original: "![[root.png]]" }];
    const pending = collectPendingNewAttachments(
      embeds,
      "",
      ["root.png"],
      []
    );
    assert.deepStrictEqual(pending, [
      { embed: embeds[0], oldpath: "root.png" },
    ]);
  });

  test("excludes embeds already written by the plugin downloader", () => {
    const embeds = [{ link: "abc_MD5.png", original: "![[abc_MD5.png]]" }];
    const pending = collectPendingNewAttachments(
      embeds,
      "notes/Attachments",
      ["notes/Attachments/abc_MD5.png"],
      ["![[abc_MD5.png]]"]
    );
    assert.deepStrictEqual(pending, []);
  });
});

describe("processMdFilesOnTimer folder creation guards", () => {
  const timerStart = mainSource.indexOf("private processMdFilesOnTimer");
  const timerEnd = mainSource.indexOf("private setTitleAsName", timerStart);
  const timerBody = mainSource.slice(timerStart, timerEnd);

  test("newfMoveReq starts false so initial note edits do not trigger attachment moves", () => {
    assert.match(mainSource, /newfMoveReq:\s*boolean\s*=\s*false;/);
  });

  test("does not eagerly create obsmdir in processMdFilesOnTimer", () => {
    assert.ok(
      !timerBody.includes("ensureFolderExists(obsmdir)"),
      "processMdFilesOnTimer must not create an empty obsmdir"
    );
  });

  test("creates mdir only right before writing or moving a resolved attachment", () => {
    const ensureIdx = timerBody.indexOf("ensureFolderExists(mdir)");
    const resolveIdx = timerBody.indexOf("resolveUniqueName(");
    const renameIdx = timerBody.indexOf("adapter.rename(oldpath, newpath)");
    assert.ok(ensureIdx > 0, "ensureFolderExists(mdir) must still be called on write/move");
    assert.ok(
      ensureIdx > resolveIdx && ensureIdx < renameIdx,
      "ensureFolderExists(mdir) must happen after resolveUniqueName and before write/rename"
    );
  });

  test("resets isProcessingTimer in a finally block", () => {
    assert.match(
      timerBody,
      /finally\s*\{[\s\S]*this\.onRet\(\);[\s\S]*this\.isProcessingTimer\s*=\s*false;[\s\S]*\}/
    );
  });
});
