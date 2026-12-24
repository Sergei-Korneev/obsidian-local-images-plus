export function isNoteExcluded(
  frontmatter: Record<string, unknown> | null | undefined,
  propertyName: string
): boolean {
  const key = String(propertyName || "")
    .trim()
    .toLowerCase();
  if (!key || !frontmatter) return false;
  const value = frontmatter[key];
  if (value === true) return true;
  if (typeof value === "string" && /^(true|yes)$/i.test(value.trim()))
    return true;
  return false;
}
