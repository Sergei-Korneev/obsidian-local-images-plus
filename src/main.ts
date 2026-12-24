import {
  Notice,
  Plugin,
  TFile,
  Editor,
  htmlToMarkdown,
  MarkdownView,
  TFolder,
  Menu,
  MenuItem,
} from "obsidian";

import SettingTab from "./settingstab";
import {
  attachmentDirForNote,
  replaceAttachmentFolderInLinks,
} from "./noteRename";

import {
  imageTagProcessor,
  getMDir,
  getRDir,
  FrontMatterParser,
  FrontMatterEmbeds,
  splitFrontmatter,
  getFrontmatterSource,
} from "./contentProcessor";

import {
  replaceAsync,
  cFileName,
  md5Sig,
  trimAny,
  logError,
  showBalloon,
  displayError,
  encObsURI,
  pathJoin,
  blobToJpegArrayBuffer,
  getFileExt,
  trimTags,
  readSamples,
  extractSamples,
  renderNameTemplate,
  resolveUniqueName,
  safeGetConfig,
  convertHtmlLines,
  extractSvgBlocks,
  FileNameCtx,
  ParsedLink,
  MarkdownLinkParser,
} from "./utils";
import { isNoteExcluded } from "./noteExclude";
import { translate } from "./i18n/index";

import {
  APP_TITLE,
  ISettings,
  DEFAULT_SETTINGS,
  MD_SEARCH_PATTERN,
  FRONTMATTER_DOWNLOAD_PATTERN,
  NOTICE_TIMEOUT,
  TIMEOUT_LIKE_INFINITY,
  FRONTMATTER_SEARCH_PATTERN,
  CANVAS_BARE_URL_PATTERN,
  TIME_DIFF,
} from "./config";

import { UniqueQueue } from "./uniqueQueue";
import { nodePath, nodeFs } from "./nodeShim";
import { moment } from "obsidian";
const path = nodePath;
import { ModalW1 } from "./modal";

//import { count, log } from "console"

export default class LocalImagesPlugin extends Plugin {
  settings: ISettings;
  modifiedQueue = new UniqueQueue<TFile>();
  intervalId = 0;
  newfProcInt: number = 0;
  private isProcessingTimer = false;
  newfCreated: Array<string> = [];
  noteModified: Array<TFile> = [];
  newfMoveReq: boolean = true;
  newfCreatedByDownloader: Array<string> = [];
  ctxMenuImageSrc: string = "";
  ctxMenuImageFile: TFile | null = null;
  origMenuShow: ((evt?: MouseEvent) => void) | null = null;

  private ribbonIconEl: HTMLElement | null = null;
  private isLoaded = false;

  onload(): void {
    this.isLoaded = true;
    this.settings = { ...DEFAULT_SETTINGS };
    this.registerCommands();
    void this.initPlugin();
  }

  // Commands registered synchronously — before any async gap —
  // so Obsidian can properly clean them up on unload.
  private registerCommands(): void {
    this.addCommand({
      id: "download-images",
      name: "Localize attachments for the current note (plugin folder)",
      callback: this.processActivePage(false),
    });

    this.addCommand({
      id: "download-images-def",
      name: "Localize attachments for the current note (Obsidian folder)",
      callback: this.processActivePage(true),
    });

    if (!this.settings.disAddCom) {
      this.ribbonIconEl = this.addRibbonIcon(
        "dice",
        APP_TITLE + "\r\nLocalize attachments (plugin folder)",
        () => {
          void this.processActivePage(false)();
        }
      );

      this.addCommand({
        id: "set-title-as-name",
        name: "Set the first found # header as a note name.",
        callback: this.setTitleAsName,
      });

      this.addCommand({
        id: "download-images-all",
        name: "Localize attachments for all your notes (plugin folder)",
        callback: this.openProcessAllModal,
      });

      this.addCommand({
        id: "convert-selection-to-URI",
        name: "Convert selection to URI",
        callback: this.convertSelToURI,
      });

      this.addCommand({
        id: "convert-selection-to-md",
        name: "Convert selection from html to markdown",
        callback: this.convertSelToMD,
      });

      this.addCommand({
        id: "remove-orphans-from-obsidian-folder",
        name: "Remove all orphaned attachments (Obsidian folder)",
        callback: () => {
          void this.removeOrphans("obsidian")();
        },
      });

      this.addCommand({
        id: "remove-orphans-from-plugin-folder",
        name: "Remove all orphaned attachments (Plugin folder)",
        callback: () => {
          void this.removeOrphans("plugin")();
        },
      });
    }
  }

  private async initPlugin(): Promise<void> {
    await this.loadSettings();
    if (!this.isLoaded) return;

    //the image widget builds its own context menu and never triggers workspace "editor-menu",
    //so remember the clicked remote image here and inject the item when the menu is about to show
    this.registerDomEvent(
      document,
      "contextmenu",
      (evt: MouseEvent) => {
        this.ctxMenuImageSrc = "";
        this.ctxMenuImageFile = null;
        if (!this.settings.contextMenuDownload) {
          return;
        }
        const target = evt.target;
        if (!(target instanceof HTMLImageElement)) {
          return;
        }
        try {
          const proto = new URL(target.src).protocol;
          if (proto === "http:" || proto === "https:" || proto === "data:") {
            this.ctxMenuImageSrc = target.src;
            const view = this.app.workspace.getActiveViewOfType(MarkdownView);
            this.ctxMenuImageFile = view?.file ?? null;
          }
        } catch (e) {
          logError("contextmenu: not an absolute url: " + target.src);
        }
      },
      true
    );

    // capture plugin 'this' — inside showAtMouseEvent, 'this' refers to Menu instance
    const plugin = this;
    this.origMenuShow = Menu.prototype.showAtMouseEvent;
    Menu.prototype.showAtMouseEvent = function (evt?: MouseEvent) {
      const src = plugin.ctxMenuImageSrc;
      const file = plugin.ctxMenuImageFile;
      plugin.ctxMenuImageSrc = "";
      plugin.ctxMenuImageFile = null;
      if (src && file && plugin.settings.contextMenuDownload) {
        this.addItem((item: MenuItem) => {
          item
            .setTitle(translate("Download this file"))
            .setSection("image")
            .setIcon("download")
            .onClick(() => {
              void plugin.downloadSingleImage(file, src);
            });
        });
      }
      return plugin.origMenuShow.call(this, evt);
    };

    // Some file has been created

    this.registerEvent(this.app.vault.on("create", async (file: TFile) => {
      logError("New file created: " + file.path);

      if (
        this.ExemplaryOfMD(file.path) &&
        !this.ThePathExcluded(String(file.parent?.path)) &&
        !this.NoteExcluded(file)
      ) {
        void this.onMdCreateFunc(file);
      } else {
        void this.onFCreateFunc(file);
      }
    }));

    // Some file has been deleted

    this.registerEvent(this.app.vault.on("delete", async (file: TFile) => {
      if (
        !file ||
        !(file instanceof TFile) ||
        !this.ExemplaryOfMD(file.path) ||
        !this.settings.removeMediaFolder ||
        this.settings.saveAttE != "nextToNoteS"
      ) {
        return;
      }

      let rootdir = this.settings.mediaRootDir;
      const useSysTrash = safeGetConfig(this.app.vault, "trashOption") === "system";

      if (
        this.settings.saveAttE !== "obsFolder" &&
        path.basename(rootdir).includes("${notename}") &&
        !rootdir.includes("${date}")
      ) {
        rootdir = rootdir.replace("${notename}", file.basename);

        if (this.settings.saveAttE == "nextToNoteS") {
          rootdir = pathJoin([path.dirname(file?.path || ""), rootdir]);
        }

        try {
          if (
            this.app.vault.getAbstractFileByPath(rootdir) instanceof TFolder
          ) {
            void this.app.vault.trash(
              this.app.vault.getAbstractFileByPath(rootdir),
              useSysTrash
            );
            this.Notify(translate("Attachment folder {p} was moved to trash can.", [rootdir]));
          }
        } catch (e) {
          logError(e);
          return;
        }
      }
    }));

    this.registerEvent(this.app.vault.on("rename", async (file: TFile, oldPath: string) => {
      if (
        !file ||
        !(file instanceof TFile) ||
        !this.ExemplaryOfMD(file.path) ||
        this.ThePathExcluded(String(file.parent?.path)) ||
        !this.settings.removeMediaFolder ||
        this.settings.saveAttE != "nextToNoteS" ||
        this.settings.pathInTags != "onlyRelative"
      ) {
        return;
      }

      const oldRootdir = attachmentDirForNote(
        this.settings.mediaRootDir,
        path.parse(oldPath)?.name
      );

      if (
        path.basename(this.settings.mediaRootDir).includes("${notename}") &&
        !this.settings.mediaRootDir.includes("${date}")
      ) {
        const newRootDir = attachmentDirForNote(
          this.settings.mediaRootDir,
          path.parse(file.path)?.name
        );
        let newRootDir_ = newRootDir;
        let oldRootdir_ = oldRootdir;

        oldRootdir_ = pathJoin([path.dirname(oldPath) || "", oldRootdir]);
        newRootDir_ = pathJoin([path.dirname(file.path) || "", newRootDir]);

        try {
          if (
            this.app.vault.getAbstractFileByPath(oldRootdir_) instanceof TFolder
          ) {
            await this.ensureFolderExists(path.dirname(newRootDir_));
            //await this.app.fileManager.renameFile(app.vault.getAbstractFileByPath(oldRootdir),newRootDir)
            await this.app.vault.adapter.rename(oldRootdir_, newRootDir_);
            this.Notify(translate("Attachment folder was renamed to {p}", [newRootDir_]));
          }
        } catch (e) {
          this.Notify(translate("Cannot move attachment folder: \r\n{p}", [String(e)]));
          logError(e);
          return;
        }
        try {
          const content = await this.app.vault.read(file);
          const updatedContent = replaceAttachmentFolderInLinks(
            content,
            oldRootdir,
            newRootDir
          );
          if (updatedContent !== content) {
            await this.app.vault.modify(file, updatedContent);
          }
        } catch (e) {
          displayError(e instanceof Error ? e : String(e), file);
        }
      }
    }));

    // Some file has been modified

    this.registerEvent(this.app.vault.on("modify", async (file: TFile) => {
      if (!this.newfMoveReq) return;
      logError("File modified: " + file.path, false);

      if (
        !file ||
        !(file instanceof TFile) ||
        this.ThePathExcluded(String(file.parent?.path)) ||
        this.NoteExcluded(file) ||
        !this.ExemplaryOfMD(file.path)
      ) {
        return;
      } else {
        if (this.settings.processAll && !this.isProcessingTimer) {
          if (!this.noteModified.includes(file)) {
            this.noteModified.push(file);
          }
          this.setupNewMdFilesProcInterval();
        }
      }
    }));

    this.registerEvent(this.app.workspace.on(
      "editor-paste",
      (evt: ClipboardEvent, editor: Editor, info: MarkdownView) => {
        if (evt.defaultPrevented) return;
        void this.onPasteFunc(evt, editor, info);
      }
    ));

    this.registerEvent(this.app.workspace.on(
      "editor-drop",
      (evt: DragEvent, editor: Editor, info: MarkdownView) => {
        if (evt.defaultPrevented) return;
        void this.onPasteFunc(evt as any, editor, info);
      }
    ));

    this.setupQueueInterval();
    this.addSettingTab(new SettingTab(this.app, this));
  }

  setupQueueInterval() {
    if (this.intervalId) {
      const intervalId = this.intervalId;
      this.intervalId = 0;
      window.clearInterval(intervalId);
    }
    if (
      this.settings.realTimeUpdate &&
      this.settings.realTimeUpdateInterval > 0
    ) {
      this.intervalId = window.setInterval(
        this.processModifiedQueue,
        this.settings.realTimeUpdateInterval * 1000
      );
      this.registerInterval(this.intervalId);
    }
  }

  private Notify(message: string) {
    showBalloon(message, this.settings.showNotifications);
  }

  private getCurrentNote(): TFile | null {
    try {
      const leaf: any = this.app.workspace.activeLeaf;
      if (leaf?.view) {
        try {
          const vtype = leaf.view.getViewType
            ? leaf.view.getViewType()
            : leaf.view.type;
          if (vtype === "canvas" && leaf.view.canvas?.file) {
            return leaf.view.canvas.file;
          }
        } catch (e) {
          logError(e);
        }
        if (leaf.view.file) {
          return leaf.view.file;
        }
      }
      if (this.app.workspace.activeEditor?.file) {
        return this.app.workspace.activeEditor.file;
      }
      const activeFile = this.app.workspace.getActiveFile();
      if (activeFile) {
        return activeFile;
      }
    } catch (e) {
      logError(e);
      this.Notify(translate("Cannot get current note! "));
    }
    return null;
  }

  private collectBasenamesFromContent(content: string): string[] {
    const basenames: string[] = [];
    const seen = new Set<string>();
    const patterns = [...MD_SEARCH_PATTERN, CANVAS_BARE_URL_PATTERN];
    for (const regex of patterns) {
      regex.lastIndex = 0;
      const matches = content.matchAll(regex);
      for (const match of matches) {
        try {
          const parsed = MarkdownLinkParser(match);
          if (parsed && parsed.link) {
            const b = path.basename(parsed.link);
            if (b && !seen.has(b)) {
              seen.add(b);
              basenames.push(b);
            }
          }
        } catch (e) {
          logError(e);
        }
      }
    }
    // Also extract bare filenames (not URLs) that look like attachments from JSON
    try {
      const re = /"([^"]+\.(?:png|jpe?g|gif|webp|svg|bmp|tiff?|ico|avif|pdf|mp3|mp4|m4a|ogg|wav|webm|mov|docx?|xlsx?|pptx?|zip|7z|txt|md))"/gi;
      let m;
      while ((m = re.exec(content)) !== null) {
        let fname = m[1];
        if (fname.startsWith("http://") || fname.startsWith("https://")) continue;
        fname = fname.replace(/^app:\/\/local\//, "").replace(/^app:\/\//, "");
        fname = path.basename(fname);
        if (fname && !seen.has(fname)) {
          seen.add(fname);
          basenames.push(fname);
        }
      }
    } catch (e) {
      logError(e);
    }
    return basenames;
  }


  private normalizeRemoteUrl(link: string): string {
    const value = String(link ?? "").trim();
    try {
      //URL parser normalizes default ports (:443, :80), encoding, etc.
      return new URL(value).href;
    } catch (e) {
      try {
        return decodeURI(value);
      } catch (_e2) {
        return value;
      }
    }
  }

  //frontmatter 'source' is used as the second referer when downloading
  private noteSource(file: TFile, fmPart: string): string {
    let source = "";
    const cachedFm = this.app.metadataCache.getFileCache(file)?.frontmatter;
    if (cachedFm) {
      for (const key of Object.keys(cachedFm)) {
        if (
          key.toLowerCase() === "source" &&
          typeof cachedFm[key] === "string"
        ) {
          source = String(cachedFm[key]).trim();
          break;
        }
      }
    }
    if (!source) {
      source = getFrontmatterSource(fmPart);
    }
    return source;
  }

  //issue #125: download only the image the user right-clicked, keep the rest of the note untouched
  private async downloadSingleImage(file: TFile, targetUrl: string) {
    if (file == null) {
      return;
    }

    try {
      const content = await this.app.vault.cachedRead(file);
      if (content.length == 0) {
        return;
      }

      const [fmPart, bodyPart] = splitFrontmatter(content);
      const source = this.noteSource(file, fmPart);
      const processor = imageTagProcessor(
        this,
        file,
        this.settings,
        false,
        source
      );
      const target = this.normalizeRemoteUrl(targetUrl);

      const onlyTarget = (replPattern: ParsedLink) => {
        const linkMatch =
          this.normalizeRemoteUrl(String(replPattern.link ?? "")) === target;
        const innerMatch =
          this.normalizeRemoteUrl(String(replPattern.innerLink ?? "")) === target;
        if (!linkMatch && !innerMatch) {
          return replPattern.replp;
        }
        return processor(replPattern);
      };

      let newFm = fmPart;
      let failed = false;

      if (this.settings.processFrontmatter) {
        const fmFixed = await replaceAsync(
          fmPart,
          FRONTMATTER_DOWNLOAD_PATTERN,
          onlyTarget
        );
        newFm = fmFixed[0];
        failed = failed || fmFixed[1];
      }

      const bodyFixed = await replaceAsync(
        bodyPart,
        MD_SEARCH_PATTERN,
        onlyTarget
      );
      failed = failed || bodyFixed[1];
      const newContent = newFm + bodyFixed[0];

      if (newContent !== content) {
        await this.app.vault.modify(file, newContent);
        this.Notify(translate("Image downloaded and linked in '{p}'.", [file.path]));
      } else if (!failed) {
        this.Notify(translate("Remote image not found in '{p}' or it is already local.", [file.path]));
      }
    } catch (e) {
      logError("Single image download failed: " + String(e), false);
      this.Notify(translate("Single image download failed: {p}", [e.message]));
    }
  }

  private async processPage(
    file: TFile,
    defaultdir: boolean = false
  ): Promise<string | null> {
    if (file == null || this.NoteExcluded(file)) {
      return null;
    }
    if (this.processingFiles.has(file.path)) {
      return null;
    }
    this.processingFiles.add(file.path);

    try {
      return await this.processPageInner(file, defaultdir);
    } finally {
      this.processingFiles.delete(file.path);
    }
  }

  private async processPageInner(
    file: TFile,
    defaultdir: boolean = false
  ): Promise<string | null> {
    if (this.settings.processCanvas && this.ExemplaryOfCANVAS(file.path)) {
      const content = await this.app.vault.cachedRead(file);
      if (content.length == 0) {
        return null;
      }
      const processor = imageTagProcessor(
        this,
        file,
        this.settings,
        defaultdir,
        "markdown"
      );
      const fixed: [string, boolean, string[], string[]] = await replaceAsync(
        content,
        MD_SEARCH_PATTERN,
        processor
      );
      if (fixed[0] === content) {
        fixed = await replaceAsync(content, CANVAS_BARE_URL_PATTERN, processor);
      }
      if (fixed[0] !== content) {
        await this.app.vault.modify(file, fixed[0]);
        this.Notify(translate("Image downloaded and linked in '{p}'.", [file.path]));
        return fixed[0];
      }
      return content;
    }

    let content = await this.app.vault.cachedRead(file);

    if (content.length == 0) {
      return null;
    }

    let [fmPart, bodyPart] = splitFrontmatter(content);

    //convert HTML to Markdown line-by-line (frontmatter untouched, markdown preserved)
    if (this.settings.convertHtmlToMd) {
      const converted = convertHtmlLines(bodyPart);
      if (converted !== bodyPart) {
        content = fmPart + converted;
        await this.app.vault.modify(file, content);
        this.Notify(translate("Note was converted from HTML to Markdown."));
        bodyPart = converted;
      }
    }

    //extract inline SVG blocks and save as .svg files
    const svgResult = extractSvgBlocks(bodyPart);
    if (svgResult.svgs.length > 0) {
      let svgText = svgResult.text;
      for (let i = 0; i < svgResult.svgs.length; i++) {
        const svgContent = svgResult.svgs[i];
        const svgName = `svg_${Date.now()}_${i}.svg`;
        const mediaDir = await getMDir(this.app, file, this.settings, defaultdir);
        const svgPath = pathJoin([mediaDir, svgName]);
        await this.ensureFolderExists(mediaDir);
        await this.app.vault.adapter.writeBinary(
          svgPath,
          new TextEncoder().encode(svgContent).buffer as ArrayBuffer
        );
        svgText = svgText.replace(
          `\x00SVG_PLACEHOLDER_${i}\x00`,
          `![[${svgPath}]]`
        );
      }
      bodyPart = svgText;
      content = fmPart + bodyPart;
      await this.app.vault.modify(file, content);
    }

    const source = this.noteSource(file, fmPart);

    const processor = imageTagProcessor(
      this,
      file,
      this.settings,
      defaultdir,
      source
    );

    //progress notification: update count as each attachment downloads
    const progressNotice = new Notice(
      translate("Downloading attachments..."), 0
    );
    let doneCount = 0;
    const wrappedProcessor = async (replPattern: any) => {
      const result = await processor(replPattern);
      doneCount++;
      progressNotice.setMessage(
        APP_TITLE + "\n" + translate("Downloading") + ": " + doneCount
      );
      return result;
    };

    //the frontmatter is processed first: a bare url match inside the body must not touch the yaml header
    const fmFixed: [string, boolean, string[], string[]] = this.settings.processFrontmatter
      ? await replaceAsync(fmPart, FRONTMATTER_DOWNLOAD_PATTERN, wrappedProcessor)
      : [fmPart, false, []];

    const bodyFixed = await replaceAsync(
      bodyPart,
      MD_SEARCH_PATTERN,
      wrappedProcessor
    );

    progressNotice.hide();

    const fixedContent: [string, boolean, Array<string>, string[]] = [
      fmFixed[0] + bodyFixed[0],
      fmFixed[1] || bodyFixed[1],
      [...fmFixed[2], ...bodyFixed[2]],
      [...(fmFixed[3] ?? []), ...(bodyFixed[3] ?? [])],
    ];

    const failedCount = fixedContent[3].length;

    if (content != fixedContent[0] && fixedContent[1] === false) {
      this.modifiedQueue.remove(file);
      await this.app.vault.modify(file, fixedContent[0]);

      fixedContent[2].forEach((element: string) => {
        this.newfCreatedByDownloader.push(element);
      });

      this.Notify(translate("Attachments for '{p}' were processed.", [file.path]));
    } else if (content != fixedContent[0] && fixedContent[1] === true) {
      this.modifiedQueue.remove(file);
      await this.app.vault.modify(file, fixedContent[0]);

      fixedContent[2].forEach((element: string) => {
        this.newfCreatedByDownloader.push(element);
      });

      this.Notify(
        translate("{p} attachment(s) could not be downloaded. Try adding a referer in frontmatter 'source' field.", [String(failedCount)]) +
        "\n" + file.path
      );
    } else {
      //suppress "nothing changed" for automatic processing — it's noise
    }
  }

  // using arrow syntax for callbacks to correctly pass this context

  processActivePage =
    (defaultdir: boolean = false) =>
    async () => {
      logError("processActivePage");
      try {
        const activeFile = this.getCurrentNote();
        if (!activeFile) {
          this.Notify(translate("Cannot get current note/canvas!"));
          return;
        }
        if (this.NoteExcluded(activeFile)) {
          this.Notify(
            translate("This note is excluded by frontmatter property '{p}'.", [
              this.settings.fmExcludeProperty,
            ])
          );
          return;
        }
        await this.processPage(activeFile, defaultdir);
      } catch (e) {
        this.Notify(translate("Please select a note or click inside selected note in canvas."));
        return;
      }
    };

  processAllPages = async () => {
    const files = this.app.vault.getMarkdownFiles();

    const pagesCount = files.length;

    const notice = this.settings.showNotifications
      ? new Notice(
          APP_TITLE + `\nStart processing. Total ${pagesCount} pages. `,
          TIMEOUT_LIKE_INFINITY
        )
      : null;

    for (const [index, file] of files.entries()) {
      if (this.ExemplaryOfMD(file.path)) {
        if (this.NoteExcluded(file)) {
          continue;
        }
        if (notice) {
          //setMessage() is undeclared but factically existing, so ignore the TS error  //@ts-expect-error
          notice.setMessage(
            APP_TITLE +
              `\nProcessing \n"${file.path}" \nPage ${index} of ${pagesCount}`
          );
        }
        await this.processPage(file);
      }
    }
    if (notice) {
      // dum @ts-expect-error
      notice.setMessage(APP_TITLE + `\n${pagesCount} pages were processed.`);

      window.setTimeout(() => {
        notice.hide();
      }, NOTICE_TIMEOUT);
    }
  };

  private async onPasteFunc(
    evt: ClipboardEvent = undefined,
    editor: Editor = undefined,
    info: MarkdownView = undefined
  ) {
    if (evt === undefined) {
      return;
    }

    if (!this.settings.realTimeUpdate) {
      return;
    }

    //drag events carry data in dataTransfer, not clipboardData;
    //file drops are handled natively by Obsidian — nothing to process here
    if (!evt.clipboardData) {
      return;
    }

    try {
      const activeFile = this.getCurrentNote();
      if (!activeFile) {
        return;
      }
      const fItems = evt.clipboardData.files;
      const tItems = evt.clipboardData.items;

      //skip if clipboard contains ANY non-text content (files, images, etc.)
      //Obsidian handles all file pastes natively — plugin only processes
      //pure text/html pastes containing media URLs
      const clipTypes = Array.from(evt.clipboardData.types);
      const hasNonText = clipTypes.some(
        (t) => t !== "text/plain" && t !== "text/html"
      );
      if (fItems.length != 0 || hasNonText) {
        return;
      }

      if (this.ThePathExcluded(String(activeFile.parent?.path)) || this.NoteExcluded(activeFile)) {
        return;
      }

      //also check individual items for file kind
      for (const item of Array.from(tItems)) {
        if (item.kind === "file") {
          return;
        }
      }

      //second pass: process string items (text/html with media links)
      for (const item of Array.from(tItems)) {
        if (item.kind == "string") {
          if (this.settings.realTimeUpdate) {
            //check patterns in RAW text (what will be in the note),
            //not in htmlToMarkdown-converted text — otherwise HTML img tags
            //trigger 'processing...' but processPage finds nothing to do
            const rawCont =
              evt.clipboardData.getData("text/html") +
              evt.clipboardData.getData("text");

            for (const reg_p of MD_SEARCH_PATTERN) {
              if (reg_p.test(rawCont)) {
                logError("content: " + rawCont);
                this.Notify(translate("Media links were found, processing..."));

                this.enqueueActivePage(activeFile);
                this.setupQueueInterval();
                break;
              }
            }
          }
          return;
        }
      }
    } catch (e) {
      logError("onPasteFunc: " + String(e), false);
      return;
    }
  }

  private removeOrphans =
    (
      type: string = undefined,
      filesToRemove: Array<TFile> = undefined,
      noteFile: TFile = undefined
    ) =>
    async () => {
      const obsmediadir = safeGetConfig(this.app.vault, "attachmentFolderPath", "./");
      const allFiles = this.app.vault.getFiles();
      let oldRootdir = this.settings.mediaRootDir;

      if (type == "plugin") {
        let orphanedAttachments = [];
        let allAttachmentsLinks = [];
        if (
          this.settings.saveAttE != "nextToNoteS" ||
          !path.basename(oldRootdir).endsWith("${notename}") ||
          oldRootdir.includes("${date}")
        ) {
          this.Notify(
            translate("This command requires the settings 'Next to note in the folder specified below' and pattern '${notename}' at the end to be enabled, also the path cannot contain ${date} pattern.\nPlease, change settings first!\r\n")
          );
          return;
        }

        if (!noteFile) {
          noteFile = this.getCurrentNote();
          if (!noteFile) {
            this.Notify(
              translate("Please, select a note or click inside a note in canvas!")
            );
            return;
          }
        }

        if (
          this.ExemplaryOfMD(noteFile.path) ||
          this.ExemplaryOfCANVAS(noteFile.path)
        ) {
          oldRootdir = oldRootdir.replace(
            "${notename}",
            path.parse(noteFile.path)?.name
          );
          oldRootdir = trimAny(
            pathJoin([path.parse(noteFile.path)?.dir, oldRootdir]),
            ["/"]
          );
          if (!(await this.app.vault.exists(oldRootdir))) {
            this.Notify(
              translate("The attachment folder {p} does not exist!", [oldRootdir])
            );
            return;
          }
          const allAttachments = await this.app.vault.getAbstractFileByPath(
            oldRootdir
          )?.children;
          const metaCache = this.app.metadataCache.getFileCache(noteFile);
          const embeds = metaCache?.embeds;
          const links = metaCache?.links;
          let frembeds: FrontMatterEmbeds = { files: [], urls: [] };
          try {
            frembeds = await FrontMatterParser(
              this,
              noteFile,
              FRONTMATTER_SEARCH_PATTERN
            );
          } catch (e) {
            logError("Frontmatter of " + noteFile.path + " skipped: " + String(e));
            this.Notify(
              translate("Frontmatter of '{p}' skipped (parse error)", [noteFile.path])
            );
          }
          logError(embeds);
          logError(links);

          if (frembeds.files?.length > 0) {
            for (const frembed of frembeds.files) {
              allAttachmentsLinks.push(frembed.link);
            }
          }
          if (embeds) {
            for (const embed of embeds) {
              allAttachmentsLinks.push(
                path.parse(embed.link).name +
                  trimTags(path.parse(embed.link).ext)
              );
              logError(path.basename(embed.link));
            }
          }
          if (links) {
            for (const link of links) {
              allAttachmentsLinks.push(
                path.parse(link.link).name + trimTags(path.parse(link.link).ext)
              );
              logError(path.basename(link.link));
            }
          }
          if (this.ExemplaryOfCANVAS(noteFile.path)) {
            let canvasData;
            try {
              canvasData = JSON.parse(await this.app.vault.cachedRead(noteFile));
            } catch (e) {
              logError("Parse canvas data error");
            }
            if (canvasData && canvasData.nodes && canvasData.nodes.length > 0) {
              for (const node of canvasData.nodes) {
                if (node.type === "file" || node.type === "image") {
                  const candidates = [
                    node.file,
                    node.url,
                    node.path,
                    node.source,
                    node.image,
                    node.media,
                    node.link,
                    node.attachment,
                    node.resource,
                    node.data,
                    node.value,
                    node.content,
                    node.filename,
                    node.name,
                    node.encodedData,
                  ];
                  for (const c of candidates) {
                    if (typeof c === "string" && c) {
                      allAttachmentsLinks.push(path.basename(c));
                    }
                  }
                  if (
                    node.data &&
                    typeof node.data === "string" &&
                    node.data.startsWith("app://")
                  ) {
                    allAttachmentsLinks.push(path.basename(node.data));
                  }
                } else if (node.type == "text") {
                  try {
                    const AllNodeLinks = (
                      await this.app.internalPlugins.plugins.canvas.instance.index.parseText(
                        node.text
                      )
                    )?.links;
                    if (AllNodeLinks) {
                      for (const Nodelink of AllNodeLinks) {
                        allAttachmentsLinks.push(path.basename(Nodelink.link));
                      }
                    }
                  } catch (e) {
                    logError(e);
                  }
                }
              }
            }
            // Also scan raw canvas content for any links not caught by structured parsing
            try {
              const canvasContent = await this.app.vault.cachedRead(noteFile);
              const extra = this.collectBasenamesFromContent(canvasContent);
              for (const b of extra) {
                if (!allAttachmentsLinks.includes(b)) {
                  allAttachmentsLinks.push(b);
                }
              }
            } catch (e) {
              logError(e);
            }
          }
          if (allAttachments) {
            for (const attach of allAttachments) {
              if (
                !allAttachmentsLinks.includes(attach.name) &&
                attach.children == undefined
              ) {
                logError("An orphan: " + attach.name);
                orphanedAttachments.push(attach);
              }
            }
          }
          logError(allAttachments);

          if (orphanedAttachments.length > 0) {
            const mod = new ModalW1(this.app);
            mod.messg =
              "Confirm remove " +
              orphanedAttachments.length +
              " orphan(s) from '" +
              oldRootdir +
              "'\r\n\r\n      ";
            mod.plugin = this;
            mod.callbackFunc = this.removeOrphans(
              "execremove",
              orphanedAttachments
            );
            mod.open();
          } else {
            this.Notify(translate("No orphaned files found!"));
          }
        }
      }

      if (type == "obsidian") {
        if (obsmediadir.slice(0, 2) == "./" || obsmediadir == "/") {
          this.Notify(
            translate("This command cannot run on vault's root or on subfolder next to note!\nPlease, change settings first!\r\n")
          );
          return;
        }

        const allAttachments =
          this.app.vault.getAbstractFileByPath(obsmediadir)?.children;
        let orphanedAttachments = [];
        let allAttachmentsLinks = [];

        const progressNotice = new Notice(
          translate("Searching for orphaned attachments..."),
          0
        );
        let processed = 0;

        if (allFiles) {
          for (const file of allFiles) {
            processed++;
            if (processed % 25 === 0) {
              progressNotice.setMessage(
                `${APP_TITLE}\n${translate("Searching")}... ${processed}/${allFiles.length}`
              );
            }
            //Fix for canvas files
            if (file !== null && this.ExemplaryOfCANVAS(file.path)) {
              logError(file);

              logError(this.app.metadataCache.getCache(file.path));

              let canvasData;
              try {
                canvasData = JSON.parse(await this.app.vault.cachedRead(file));
              } catch (e) {
                logError("Parse canvas data error");
                continue;
              }

              if (canvasData.nodes && canvasData.nodes.length > 0) {
                for (const node of canvasData.nodes) {
                  logError(node);

                  if (node.type === "file" || node.type === "image") {
                    logError("file/image json");

                    const candidates = [
                      node.file,
                      node.url,
                      node.path,
                      node.source,
                      node.image,
                      node.media,
                      node.link,
                      node.attachment,
                      node.resource,
                      node.data,
                      node.value,
                      node.content,
                      node.filename,
                      node.name,
                      node.encodedData,
                    ];
                    for (const c of candidates) {
                      if (typeof c === "string" && c) {
                        allAttachmentsLinks.push(path.basename(c));
                      }
                    }
                    if (
                      node.data &&
                      typeof node.data === "string" &&
                      node.data.startsWith("app://")
                    ) {
                      allAttachmentsLinks.push(path.basename(node.data));
                    }
                  } else if (node.type == "text") {
                    logError("text json");

                    //https://github.com/Fevol/obsidian-typings
                    //Undocumented API, may be altered in the future
                    const AllNodeLinks = (
                      await this.app.internalPlugins.plugins.canvas.instance.index.parseText(
                        node.text
                      )
                    )?.links;

                    logError(AllNodeLinks);

                    if (AllNodeLinks === undefined) {
                      continue;
                    }

                    for (const Nodelink of AllNodeLinks) {
                      allAttachmentsLinks.push(path.basename(Nodelink.link));
                    }
                  }
                }
              }
              // Also scan raw canvas content
              try {
                const canvasContent = await this.app.vault.cachedRead(file);
                const extra = this.collectBasenamesFromContent(canvasContent);
                for (const b of extra) {
                  if (!allAttachmentsLinks.includes(b)) {
                    allAttachmentsLinks.push(b);
                  }
                }
              } catch (e) {
                logError(e);
              }
            }

            if (file !== null && this.ExemplaryOfMD(file.path)) {
              const metaCache = this.app.metadataCache.getCache(file.path);
              const embeds = metaCache?.embeds;
              const links = metaCache?.links;
              let frembeds: FrontMatterEmbeds = {
                files: [],
                urls: [],
              };
              try {
                frembeds = await FrontMatterParser(
                  this,
                  file,
                  FRONTMATTER_SEARCH_PATTERN
                );
              } catch (e) {
                logError("Frontmatter of " + file.path + " skipped: " + String(e));
                this.Notify(
                  translate("Frontmatter of '{p}' skipped (parse error)", [file.path])
                );
              }

              logError(embeds);
              logError(links);

              if (frembeds.files?.length > 0) {
                for (const frembed of frembeds.files) {
                  allAttachmentsLinks.push(frembed.link);
                }
              }
              if (embeds) {
                for (const embed of embeds) {
                  const parsedPath = path.parse(embed.link);
                  allAttachmentsLinks.push(
                    parsedPath.name + trimTags(parsedPath.ext)
                  );
                }
              }
              if (links) {
                for (const link of links) {
                  const parsedPath = path.parse(link.link);
                  allAttachmentsLinks.push(
                    parsedPath.name + trimTags(parsedPath.ext)
                  );
                }
              }
            }
          }

          progressNotice.hide();
          logError(allAttachments);

          for (const attach of allAttachments) {
            if (
              !allAttachmentsLinks.includes(attach.name) &&
              attach.children == undefined
            ) {
              logError(allAttachmentsLinks);
              logError(attach.name);
              logError("orph: " + attach.name);
              orphanedAttachments.push(attach);
            }
          }
        }

        logError("Orphaned: ");
        logError(orphanedAttachments, true);
        if (orphanedAttachments.length > 0) {
          const mod = new ModalW1(this.app);
          mod.messg =
            "Confirm remove " +
            orphanedAttachments.length +
            " orphan(s) from '" +
            String(obsmediadir) +
            "  '\r\n \
          NOTE: Be careful when running this command on Obsidian attachments folder, since some html-linked files may also be moved.\r\n      ";
          mod.plugin = this;
          mod.callbackFunc = this.removeOrphans(
            "execremove",
            orphanedAttachments
          );
          mod.open();
        } else {
          this.Notify(translate("No orphaned files found!"));
        }
      }

      if (type == "execremove") {
        const useSysTrash =
          safeGetConfig(this.app.vault, "trashOption") === "system";
        const remcompl = this.settings.removeOrphansCompl;
        let msg = "";

        if (filesToRemove) {
          filesToRemove.forEach((el: TFile) => {
            if (remcompl) {
              msg = "were deleted completely.";
              void this.app.vault.delete(el, true);
            } else {
              if (useSysTrash) {
                msg = "were moved to the system garbage can.";
              } else {
                msg = "were moved to the Obsidian garbage can.";
              }
              void this.app.vault.trash(el, useSysTrash);
            }
          });
        }

        this.Notify(translate("{p} file(s) {p}", [String(filesToRemove.length), msg]));
      }
    };

  private openProcessAllModal = () => {
    const mod = new ModalW1(this.app);
    mod.messg = "Confirm processing all pages.\r\n ";
    mod.plugin = this;
    mod.callbackFunc = this.processAllPages;
    mod.open();
  };

  private async onMdCreateFunc(file: TFile) {
    if (
      !file ||
      !(file instanceof TFile) ||
      !this.settings.processCreated ||
      !this.ExemplaryOfMD(file.path)
    )
      return;

    const timeGapMs = Math.abs(Date.now() - file.stat.ctime);

    if (timeGapMs > TIME_DIFF) return;

    logError("func onMdCreateFunc: " + file.path);
    logError(file, true);

    const cont = await this.app.vault.cachedRead(file);

    logError(cont);

    this.enqueueActivePage(file);
    this.setupQueueInterval();
    this.setupNewMdFilesProcInterval();
  }

  private async onFCreateFunc(file: TFile) {
    if (
      !file ||
      !(file instanceof TFile) ||
      this.ExemplaryOfMD(file.path) ||
      this.ExemplaryOfCANVAS(file.path) ||
      !this.settings.processAll
    )
      return;

    if (!file.stat.ctime) return;

    const timeGapMs = Math.abs(Date.now() - file.stat.mtime);

    if (timeGapMs > TIME_DIFF) return;

    this.newfCreated.push(file.path);
    this.newfMoveReq = true;
    this.setupNewMdFilesProcInterval();
    logError("file created  ");
  }

  private ExemplaryOfMD(pat: string) {
    const includeRegex = new RegExp(this.settings.includepattern, "i");
    return pat.match(includeRegex)?.groups?.md != undefined;
  }

  private ExemplaryOfCANVAS(pat: string) {
    const includeRegex = new RegExp(this.settings.includepattern, "i");
    return pat.match(includeRegex)?.groups?.canvas != undefined;
  }

  private ThePathExcluded(pat: string) {
    const includeRegex = new RegExp(
      this.settings.ExcludedFoldersListRegexp,
      "i"
    );
    logError(pat.match(includeRegex));
    return (
      pat.match(includeRegex) != null &&
      trimAny(this.settings.ExcludedFoldersList, [" "]).length != 0
    );
  }

  private NoteExcluded(file: TFile): boolean {
    if (!file || !(file instanceof TFile)) return false;
    return isNoteExcluded(
      this.app.metadataCache.getFileCache(file)?.frontmatter,
      this.settings.fmExcludeProperty
    );
  }

  private onRet() {
    logError("onret");
    logError("noteModified");

    this.newfCreated = [];
    this.newfCreatedByDownloader = [];
    this.noteModified = [];
    this.newfMoveReq = false;
    window.clearInterval(this.newfProcInt);
    this.newfProcInt = 0;
  }

  private processMdFilesOnTimer = async () => {
    //prevent re-entry: vault.modify inside this handler triggers on("modify")
    //which restarts the timer and causes duplicate "note processed" notifications
    if (this.isProcessingTimer) return;
    this.isProcessingTimer = true;

    logError("processMdFilesOnTimer: \r\nNote:\r\n");

    try {
      window.clearInterval(this.newfProcInt);
      this.newfProcInt = 0;
      this.newfMoveReq = false;
      let itemcount = 0;

      for (const note of this.noteModified) {
        const metaCache = this.app.metadataCache.getFileCache(note);
        let filedata = await this.app.vault.cachedRead(note);
        const mdir = await getMDir(this.app, note, this.settings);
        const obsmdir = await getMDir(this.app, note, this.settings, true);
        const embeds = metaCache?.embeds;

        if (obsmdir != "" && !(await this.app.vault.adapter.exists(obsmdir))) {
          if (!this.settings.DoNotCreateObsFolder) {
            void this.ensureFolderExists(obsmdir);
            this.Notify(
              translate("You obsidian media folder set to {p}, and has been created by the plugin. Please, try again.", [obsmdir])
            );
            this.onRet();
          }
          return;
        }

        if (embeds || MD_SEARCH_PATTERN.some((reg_p) => reg_p.test(filedata))) {
          await this.ensureFolderExists(mdir);

          for (let el of embeds ?? []) {
            logError(el);

            const elBaseName = path.basename(el.link);
            let oldpath = pathJoin([obsmdir, elBaseName]);
            let oldtag = el.original;

            logError(this.newfCreated);

            if (
              (this.newfCreated.indexOf(el.link) != -1 ||
                (obsmdir != "" &&
                  (this.newfCreated.includes(oldpath) ||
                    this.newfCreated.includes(el.link)))) &&
              !this.newfCreatedByDownloader.includes(oldtag)
            ) {
              if (!(await this.app.vault.adapter.exists(oldpath))) {
                logError(`Cannot find ${el.link} skipping...`);
                continue;
              }

              const samples = await readSamples(
                this.app.vault.adapter,
                oldpath
              );
              const oldMD5 = md5Sig(samples);
              const fileExt = await getFileExt(samples[0], oldpath);

              logError("oldext: " + fileExt);

              let newBinData: ArrayBuffer | null = null;
              let contentHash: string = oldMD5;
              let targetExt: string = path.extname(el.link);
              if (!targetExt && fileExt && fileExt != "unknown") {
                targetExt = "." + fileExt;
              }

              if (this.settings.PngToJpegLocal && fileExt == "png") {
                const compExt =
                  this.settings.ImgCompressionType == "image/webp"
                    ? ".webp"
                    : ".jpeg";
                logError("Compressing image to " + compExt);

                newBinData = await blobToJpegArrayBuffer(
                  await this.app.vault.adapter.readBinary(oldpath),
                  this.settings.JpegQuality * 0.01,
                  this.settings.ImgCompressionType
                );
                logError("newBinData: ");
                logError(newBinData);

                if (newBinData != null) {
                  contentHash = md5Sig(extractSamples(newBinData));
                  targetExt = compExt;
                }
              }

              const nameCtx: FileNameCtx = {
                md5: contentHash,
                originalname: path.parse(el.link)?.name ?? "",
                notename: note.basename,
                date: moment().format(this.settings.DateFormat),
                unique: Math.random().toString(16).slice(2),
              };
              const baseName = renderNameTemplate(
                this.settings.FileNameTemplate,
                nameCtx,
                "file"
              );

              const resolved = await resolveUniqueName(
                this.app.vault.adapter,
                mdir,
                baseName,
                targetExt,
                contentHash,
                newBinData !== null
                  ? { kind: "data", data: newBinData }
                  : { kind: "file", path: oldpath }
              );
              const newpath = resolved.fileName;
              const needWrite = resolved.needWrite;
              let { pathWiki, pathMd, pathMdAngle } = await getRDir(
                note,
                this.settings,
                newpath
              );

              if (!needWrite) {
                if (oldpath != newpath) {
                  logError(path.dirname(oldpath));
                  logError("Deleting duplicate file: " + oldpath);
                  await this.app.vault.adapter.remove(oldpath);
                }
              } else if (newpath != oldpath) {
                logError(`renaming  ${oldpath}  to  ${newpath}`);
                try {
                  if (newBinData != null) {
                    await this.app.vault.adapter.writeBinary(
                      newpath,
                      newBinData
                    );
                    await this.app.vault.adapter.remove(oldpath);
                  } else {
                    await this.app.vault.adapter.rename(oldpath, newpath);
                  }
                } catch (error) {
                  logError(error);
                }
              }

              // const vvv = MarkdownLinkParser(el.link);
              const useMdLinks =
                this.settings.useMarkdownLinkFormat ||
                safeGetConfig(this.app.vault, "useMarkdownLinks", false);

              let newtag = oldtag.replace(el.link, pathWiki);

              if (useMdLinks) {
                const mdLink = this.settings.useMarkdownLinkFormat
                  ? `<${pathMdAngle}>`
                  : pathMd;
                newtag = oldtag.replace(encObsURI(el.link), mdLink);
              }

              filedata = filedata.replaceAll(oldtag, newtag);
              itemcount++;
            }
          }
        }
        if (itemcount > 0) {
          await this.app.vault.modify(note, filedata);
          this.Notify(
            translate("{p} attachments for note {p} were processed.", [String(itemcount), note.path])
          );
          itemcount = 0;
        }
      }
    } catch (e) {
      logError(e);
      this.onRet();
    }
    this.onRet();
    this.isProcessingTimer = false;
  };

  private setTitleAsName = async () => {
    try {
      const noteFile = this.getCurrentNote();
      const fileData = await this.app.vault.cachedRead(noteFile);
      const title = fileData.match(/^#{1,6} .+?($|\n)/gm);
      let ind = 0;
      if (title !== null) {
        const newName = cFileName(
          trimAny(title[0].toString(), ["#", " "])
        ).slice(0, 200);
        let fullPath = pathJoin([noteFile.parent.path, newName + ".md"]);
        let fExist = await this.app.vault.exists(fullPath);
        if (
          trimAny(noteFile.path, ["\\", "/"]) != trimAny(fullPath, ["\\", "/"])
        ) {
          while (fExist) {
            ind++;
            let fullPath = pathJoin([
              noteFile.parent.path,
              newName + " (" + ind + ")" + ".md",
            ]);
            await this.app.vault.exists(fullPath);
          }
          await this.app.vault.rename(noteFile, fullPath);

          this.Notify(translate("The note was renamed to {p}", [fullPath]));
        }
      }
    } catch (e) {
      this.Notify(translate("Cannot rename."));
      return;
    }
  };

  setupNewMdFilesProcInterval() {
    logError("func setupNewFilesProcInterval: \r\n");
    window.clearInterval(this.newfProcInt);
    this.newfProcInt = 0;
    this.newfProcInt = window.setInterval(
      this.processMdFilesOnTimer,
      this.settings.realTimeUpdateInterval * 1000
    );
    this.registerInterval(this.newfProcInt);
  }

  private convertSelToURI = async () => {
    this.app.workspace.activeEditor.editor.replaceSelection(
      encObsURI(await this.app.workspace.activeEditor.getSelection())
    );
  };

  private convertSelToMD = async () => {
    this.app.workspace.activeEditor.editor.replaceSelection(
      htmlToMarkdown(await this.app.workspace.activeEditor.getSelection())
    );
  };

  private processingFiles = new Set<string>();

  processModifiedQueue = async () => {
    const iteration = this.modifiedQueue.iterationQueue();
    for (const page of iteration) {
      if (this.processingFiles.has(page.path)) continue;
      void this.processPage(page, false);
    }
  };

  enqueueActivePage(activeFile: TFile) {
    this.modifiedQueue.push(
      activeFile,
      1 //this.settings.realTim3AttemptsToProcess
    );
  }

  // ------------  Load / Save settings -----------------
  onunload(): void {
    this.isLoaded = false;

    // Official Plugin.removeCommand API (Obsidian 1.7.2+)
    const cmdIds = [
      "download-images", "download-images-def",
      "set-title-as-name", "download-images-all",
      "convert-selection-to-URI", "convert-selection-to-md",
      "remove-orphans-from-obsidian-folder",
      "remove-orphans-from-plugin-folder",
    ];
    for (const id of cmdIds) {
      try { this.removeCommand(id); } catch (_) {}
    }

    try {
      if (this.ribbonIconEl) {
        this.ribbonIconEl.remove();
        this.ribbonIconEl = null;
      }
      if (this.origMenuShow) {
        Menu.prototype.showAtMouseEvent = this.origMenuShow;
        this.origMenuShow = null;
      }
      if (this.intervalId) {
        window.clearInterval(this.intervalId);
        this.intervalId = 0;
      }
      if (this.newfProcInt) {
        window.clearInterval(this.newfProcInt);
        this.newfProcInt = 0;
      }
    } catch (e) {
      // cleanup must not throw
    }

    this.noteModified = [];
    this.newfCreated = [];
    this.newfCreatedByDownloader = [];
    logError(" unloaded.");
  }

  async loadSettings() {
    const data = await this.loadData();
    this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
    if (
      data &&
      typeof data.FileNameTemplate !== "string" &&
      typeof data.useMD5ForNewAtt === "boolean"
    ) {
      this.settings.FileNameTemplate = data.useMD5ForNewAtt
        ? "${md5}_MD5"
        : "${originalname}";
    }
    if ("useMD5ForNewAtt" in this.settings) {
      delete (this.settings as any).useMD5ForNewAtt;
    }
    this.setupQueueInterval();
  }

  async saveSettings() {
    try {
      await this.saveData(this.settings);
    } catch (error) {
      displayError(error);
    }
  }

  async ensureFolderExists(folderPath: string) {
    try {
      await this.app.vault.createFolder(folderPath);
      return;
    } catch (e) {
      logError(e);
      return;
    }
  }
}
