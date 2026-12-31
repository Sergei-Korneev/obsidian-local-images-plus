/* Pure helpers for matching newly created local attachments to a note's embeds. */

export interface EmbedRef {
  link: string;
  original: string;
}

export interface PendingAttachment<T extends EmbedRef = EmbedRef> {
  embed: T;
  oldpath: string;
}

function getBaseName(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function joinVaultPath(dir: string, fileName: string): string {
  const cleanDir = dir.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  return cleanDir ? `${cleanDir}/${fileName}` : fileName;
}

/**
 * Return only embeds whose corresponding path inside Obsidian's attachment
 * folder (`obsmdir`) was newly created and not produced by the plugin's own
 * downloader.
 */
export function collectPendingNewAttachments<T extends EmbedRef>(
  embeds: readonly T[] | undefined,
  obsmdir: string,
  newfCreated: readonly string[],
  newfCreatedByDownloader: readonly string[]
): Array<PendingAttachment<T>> {
  if (!embeds || embeds.length === 0 || newfCreated.length === 0) {
    return [];
  }

  const pending: Array<PendingAttachment<T>> = [];
  for (const embed of embeds) {
    const baseName = getBaseName(embed.link);
    if (!baseName) {
      continue;
    }
    const oldpath = joinVaultPath(obsmdir, baseName);
    if (
      newfCreated.includes(oldpath) &&
      !newfCreatedByDownloader.includes(embed.original)
    ) {
      pending.push({ embed, oldpath });
    }
  }
  return pending;
}
