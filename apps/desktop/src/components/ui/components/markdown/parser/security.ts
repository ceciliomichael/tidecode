// Accept ordinary relative and fragment URLs, plus explicitly permitted schemes.
export function safeMarkdownUrl(
  value: string | undefined,
  media = false,
): string | undefined {
  if (!value) return undefined;
  const url = value.trim();
  if (
    !url ||
    /[\u0000-\u001f\u007f]/.test(url) ||
    url.includes("\\") ||
    url.startsWith("//")
  )
    return undefined;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1].toLowerCase();
  if (
    scheme &&
    !(media ? ["http", "https"] : ["http", "https", "mailto", "tel"]).includes(
      scheme,
    )
  )
    return undefined;
  return url;
}
export function allowedValue<T extends string>(
  value: string | undefined,
  allowed: readonly T[],
  fallback: T,
): T {
  return allowed.includes(value as T) ? (value as T) : fallback;
}

/** Remote media is a deliberate, credential-free HTTP(S) request. Never
 * hand arbitrary or credential-bearing schemes to a media element. */
export function remoteMarkdownMediaUrl(value: string | undefined): string | undefined {
  if (!value || value.length > 4096 || !/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (!url.hostname || url.username || url.password || !["http:", "https:"].includes(url.protocol)) return undefined;
    return url.href;
  } catch { return undefined; }
}
