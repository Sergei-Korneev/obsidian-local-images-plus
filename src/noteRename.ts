/* Pure helpers for updating attachment paths after a note rename. */

export function attachmentDirForNote(
  mediaRootDir: string,
  noteName: string
): string {
  return mediaRootDir.replace("${notename}", noteName);
}

export function replaceAttachmentFolderInLinks(
  content: string,
  oldRootDir: string,
  newRootDir: string
): string {
  if (!oldRootDir || oldRootDir === newRootDir) {
    return content;
  }

  const encodedOldRootDir = encodeURI(oldRootDir);
  const encodedNewRootDir = encodeURI(newRootDir);
  const replacements: Array<[string, string]> = [
    ["[" + oldRootDir, "[" + newRootDir],
    ["](" + encodedOldRootDir, "](" + encodedNewRootDir],
    ["](<" + encodedOldRootDir, "](<" + encodedNewRootDir],
    ["](<" + oldRootDir, "](<" + newRootDir],
  ];

  let updated = content;
  for (const [oldPart, newPart] of replacements) {
    updated = updated.split(oldPart).join(newPart);
  }
  return updated;
}
