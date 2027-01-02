export type WorkspaceMarkdownTarget =
  | { kind: 'anchor'; anchor: string }
  | { kind: 'file'; relative: string; anchor?: string }
  | { kind: 'external'; url: string }

export type ChatMarkdownTarget =
  | WorkspaceMarkdownTarget
  | { kind: 'blocked'; reason: string }

/** Browser destinations must be ordinary HTTP(S), never arbitrary shell protocols. */
export function markdownWebUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 4096 ||
    !/^https?:\/\//i.test(value) || /[\u0000-\u0020\u007f\\]/.test(value)) return undefined
  try {
    const url = new URL(value)
    if (!url.hostname || url.username || url.password || !['http:', 'https:'].includes(url.protocol)) return undefined
    return url.href
  } catch { return undefined }
}

function decode(value: string) {
  try { return decodeURIComponent(value) } catch { return undefined }
}

/**
 * Chat paths refer to the conversation's registered project, not to the
 * renderer URL or the currently selected workspace. The native project
 * bridge independently validates the path when a user actually follows it.
 */
export function resolveChatMarkdownTarget(href: string | undefined, rootPath: string | undefined): ChatMarkdownTarget {
  const blocked = (reason: string): ChatMarkdownTarget => ({ kind: 'blocked', reason })
  if (!href || href.length > 4096 || /[\u0000-\u001f\u007f]/.test(href)) return blocked('Invalid link.')
  const web = markdownWebUrl(href)
  if (web) return { kind: 'external', url: web }
  if (href.startsWith('#')) return { kind: 'anchor', anchor: href.slice(1) }
  if (/^sandbox:/i.test(href)) return blocked('Sandbox files are not available in this project.')
  const isFileUrl = /^file:/i.test(href)
  const isDrive = /^[a-z]:[\\/]/i.test(href)
  if (!isFileUrl && !isDrive && /^[a-z][a-z0-9+.-]*:/i.test(href)) return blocked('Unsupported link protocol.')
  if (!rootPath) return blocked('This conversation has no registered project.')

  const hash = href.indexOf('#')
  let file = hash < 0 ? href : href.slice(0, hash)
  const anchor = hash < 0 ? undefined : decode(href.slice(hash + 1))
  if (hash >= 0 && (anchor === undefined || /[\u0000-\u001f\u007f]/.test(anchor))) return blocked('Invalid section link.')
  if (file.includes('?')) return blocked('Invalid file link.')
  // file URLs cannot target hosts, UNC shares, or device paths. Local absolute
  // paths are accepted only within this project; no arbitrary OS opening.
  if (isFileUrl) {
    if (!/^file:\/\/\/(?!\/)/i.test(file)) return blocked('Only local project files are available.')
    file = file.slice(7)
    if (/^\/[a-z]:\//i.test(file)) file = file.slice(1)
  }
  const root = rootPath.replaceAll('\\', '/')
  const normalizedRoot = root.replace(/\/$/, '')
  const windowsRoot = /^[a-z]:\//i.test(root)
  const canonicalRoot = windowsRoot ? normalizedRoot.toLowerCase() : normalizedRoot
  // Permit Markdown's standard percent-encoded path segments but not encoded
  // separators, control characters or Windows reserved names. Decode once.
  const normalizedFile = file.replaceAll('\\', '/')
  if (normalizedFile.startsWith('//')) return blocked('Network and device paths are not available.')
  const pathSegments = normalizedFile.split('/')
  const segments: string[] = []
  for (const raw of pathSegments) {
    const segment = decode(raw)
    if (segment === undefined || /[\u0000-\u001f\u007f\\/]/.test(segment)) return blocked('Invalid file path.')
    segments.push(segment)
  }
  let path = segments.join('/')
  const absolute = isFileUrl || isDrive || (!windowsRoot && path.startsWith('/'))
  if (absolute) {
    const comparable = windowsRoot ? path.toLowerCase() : path
    if (!comparable.startsWith(canonicalRoot + '/')) return blocked('File is outside this conversation’s project.')
    path = path.slice(normalizedRoot.length + 1)
  } else {
    path = path.replace(/^\/?@workspace\//, '').replace(/^\//, '')
  }
  const parts: string[] = []
  for (const name of path.split('/')) {
    if (!name || name === '.') continue
    if (name === '..') {
      if (!parts.length) return blocked('File is outside this conversation’s project.')
      parts.pop()
      continue
    }
    if (/[\u0000-\u001f\u007f\\/:<>"|?*]/.test(name) || /[ .]$/.test(name) ||
        /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name)) return blocked('Invalid file path.')
    parts.push(name)
  }
  if (!parts.length || path.endsWith('/')) return blocked('Choose a project file, not a folder.')
  return { kind: 'file', relative: parts.join('/'), anchor }
}

/** Resolve URL paths against the Markdown file's directory. Dot segments are
 * resolved in project space, not by URL/OS resolution that can clamp escapes.
 * The project's main-process reference checks still guard the actual read. */
export function resolveMarkdownTarget(source: string, href: string | undefined): WorkspaceMarkdownTarget | undefined {
  if (!href || href.length > 4096 || /[\u0000-\u001f\u007f\\]/.test(href) || href.startsWith('//')) return undefined
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    const url = markdownWebUrl(href)
    return url ? { kind: 'external', url } : undefined
  }
  const hash = href.indexOf('#')
  const path = hash < 0 ? href : href.slice(0, hash)
  const anchor = hash < 0 ? undefined : decode(href.slice(hash + 1))
  if (hash >= 0 && (anchor === undefined || /[\u0000-\u001f\u007f]/.test(anchor))) return undefined
  if (!path) return anchor === undefined ? undefined : { kind: 'anchor', anchor }
  // Query parameters have no document-view semantics. Encoded '?' is rejected
  // as a Windows path character below as well.
  if (path.includes('?') || path.endsWith('/')) return undefined
  const parts = path.startsWith('/') ? [] : source.split('/').slice(0, -1)
  const segments = path.replace(/^\//, '').split('/')
  for (const raw of segments) {
    const part = decode(raw)
    if (part === undefined || /[\u0000-\u001f\u007f\\/:<>"|?*]/.test(part)) return undefined
    if (!part || part === '.') continue
    if (part === '..') {
      if (!parts.length) return undefined
      parts.pop()
      continue
    }
    if (/[ .]$/.test(part) || /^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(part)) return undefined
    parts.push(part)
  }
  const relative = parts.join('/')
  if (!relative || relative.length > 4096) return undefined
  // A self-link (including a project-absolute one) stays in its current tab.
  if (relative.toLowerCase() === source.toLowerCase() && anchor !== undefined) return { kind: 'anchor', anchor }
  return { kind: 'file', relative, anchor }
}
