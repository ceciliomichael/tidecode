import { constants, type Stats } from 'node:fs'
import { link, lstat, mkdtemp, open, realpath, rename, rmdir, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import type { MarkdownFileInfo, ProjectFileExport } from '../../src/shared/projectWorkspace.ts'
import { rasterMediaType, sourcePreviewType } from '../../src/shared/projectPreview.ts'
import { hideActiveSaveStage, inspectProjectTarget, maxEditorPreviewBytes, parseProjectReference, sameEntry, WorkspaceAccessError } from './projectFilesystem.ts'

interface ExportDialogs {
  chooseDestination: (suggestedName: string) => Promise<string | undefined>
  confirmReplace: (filename: string) => Promise<boolean>
  authorize: () => void
}
const canceled = { canceled: true } as const
const changedSource = () => new WorkspaceAccessError('The source file changed. Try saving it again.')
const changedDestination = () => new WorkspaceAccessError('The destination changed. No existing file was overwritten.')

function sameVersion(a: Stats, b: Stats, compareChangeTime = true) {
  return a.isFile() && b.isFile() && sameEntry(a, b) &&
    a.size === b.size && a.mtimeMs === b.mtimeMs &&
    (!compareChangeTime || a.ctimeMs === b.ctimeMs)
}
function safeName(name: string) {
  try { return !/[\u0000-\u001f\u007f]/.test(name) && parseProjectReference(name).length === 1 } catch { return false }
}
function suggestedFilename(original: string, options: unknown) {
  const proposed = options && typeof options === 'object' && 'suggestedName' in options ? options.suggestedName : undefined
  // Only a basename with the source's actual extension. Do not allow a
  // model-provided label to disguise an executable or redirect the save dialog.
  return typeof proposed === 'string' && proposed.length <= 255 && safeName(proposed) &&
    path.extname(proposed).toLowerCase() === path.extname(original).toLowerCase() ? proposed : original
}
async function fileOrMissing(target: string) {
  try {
    const info = await lstat(target)
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) {
      throw new WorkspaceAccessError('Choose a regular file location, not a link, folder or special file.')
    }
    return info
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
    throw error
  }
}
async function copyBytes(input: FileHandle, output: FileHandle, size: number) {
  // The file stays in the main process and memory use is constant even for GBs.
  const chunk = Buffer.alloc(Math.min(size, 1024 * 1024))
  for (let at = 0; at < size;) {
    const { bytesRead } = await input.read(chunk, 0, Math.min(chunk.length, size - at), at)
    if (!bytesRead) throw changedSource()
    for (let n = 0; n < bytesRead;) {
      const { bytesWritten } = await output.write(chunk, n, bytesRead - n, at + n)
      if (!bytesWritten) throw new WorkspaceAccessError('The destination could not be written.')
      n += bytesWritten
    }
    at += bytesRead
  }
}

/** Export a project file, never execute it. The destination comes exclusively
 * from a native user dialog; neither a Markdown link nor its label can choose
 * an arbitrary output path. Like other workspace filesystem operations, these
 * identity checks do not provide an OS sandbox against hostile concurrent
 * filesystem changes. Stage in the destination volume and never publish by
 * overwriting an unchecked path. */
export async function exportProjectFile(root: string, relative: unknown, options: unknown, dialogs: ExportDialogs): Promise<ProjectFileExport> {
  const parts = parseProjectReference(relative)
  const basename = parts.at(-1)
  if (!basename) throw new WorkspaceAccessError('Choose a regular project file.')
  const rootInfo = (await inspectProjectTarget(root, [])).info
  const source = await inspectProjectTarget(root, parts)
  if (!source.info.isFile() || source.info.nlink !== 1 || !Number.isSafeInteger(source.info.size)) {
    throw new WorkspaceAccessError('Only regular, unlinked project files can be saved.')
  }

  async function verifySource() {
    const current = await inspectProjectTarget(root, parts)
    const currentRoot = await inspectProjectTarget(root, [])
    if (!sameEntry(rootInfo, currentRoot.info) || !sameVersion(source.info, current.info) || current.info.nlink !== 1) throw changedSource()
    return current
  }

  dialogs.authorize()
  const selected = await dialogs.chooseDestination(suggestedFilename(basename, options))
  if (!selected) return canceled
  dialogs.authorize()
  await verifySource()
  // Only the actual picker result is accepted, never a renderer-provided destination.
  if (!path.isAbsolute(selected) || selected.includes('\0') ||
      (process.platform === 'win32' && /^\\\\[?.]\\/.test(selected))) {
    throw new WorkspaceAccessError('Choose a valid destination file.')
  }
  const pickedParent = path.dirname(selected)
  const filename = path.basename(selected)
  if (!safeName(filename)) throw new WorkspaceAccessError('Choose a valid filename.')
  const canonicalParent = await realpath(pickedParent)
  const parent = await inspectProjectTarget(canonicalParent, [])
  const target = path.join(parent.target, filename)
  if (path.relative(source.target, target) === '') throw new WorkspaceAccessError('Choose a destination different from the original file.')
  const existing = await fileOrMissing(target)
  if (existing && sameEntry(existing, source.info)) throw new WorkspaceAccessError('Choose a destination different from the original file.')
  if (existing && !await dialogs.confirmReplace(filename)) return canceled

  async function verifyParent() {
    const current = await inspectProjectTarget(canonicalParent, [])
    if (!sameEntry(parent.info, current.info) || path.relative(canonicalParent, await realpath(pickedParent)) !== '') {
      throw changedDestination()
    }
  }
  async function verifyDestination() {
    await verifyParent()
    const latest = await fileOrMissing(target)
    if (existing ? !latest || !sameVersion(existing, latest) : latest !== undefined) throw changedDestination()
  }
  dialogs.authorize()
  await verifyDestination()
  await verifySource()

  const flags = constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK)
  const input = await open(source.target, flags)
  let stage: string | undefined
  let stageInfo: Stats | undefined
  let reveal: (() => void) | undefined
  let copyInfo: Stats | undefined
  let originalMoved = false
  let keepRecovery = false
  try {
    const opened = await input.stat()
    if (!sameVersion(source.info, opened) || opened.nlink !== 1) throw changedSource()
    await verifySource()
    await verifyDestination()
    stage = await mkdtemp(path.join(parent.target, '.tidecode-export-'))
    reveal = hideActiveSaveStage(stage)
    const stageName = path.basename(stage)
    stageInfo = (await inspectProjectTarget(parent.target, [stageName])).info
    const staged = path.join(stage, 'copy')
    const backup = path.join(stage, 'original')
    async function verifyStage() {
      await verifyParent()
      const current = await inspectProjectTarget(parent.target, [stageName])
      if (!stageInfo || !sameEntry(stageInfo, current.info) || !current.info.isDirectory()) throw changedDestination()
    }
    const output = await open(staged, 'wx', 0o600)
    try {
      copyInfo = await output.stat()
      await copyBytes(input, output, opened.size)
      await output.sync()
      if ((await output.stat()).size !== opened.size || !sameVersion(opened, await input.stat())) throw changedSource()
    } finally {
      await output.close()
    }
    await verifySource()
    await verifyDestination()
    await verifyStage()
    const stagedInfo = (await inspectProjectTarget(parent.target, [stageName, 'copy'])).info
    if (!sameEntry(copyInfo, stagedInfo) || stagedInfo.size !== opened.size || stagedInfo.nlink !== 1) throw changedDestination()
    dialogs.authorize()
    if (existing) {
      // Move the confirmed original into the unique stage first. A racing
      // writer that recreates the destination can never be overwritten.
      await rename(target, backup)
      originalMoved = true
      const backedUp = (await inspectProjectTarget(parent.target, [stageName, 'original'])).info
      if (!sameVersion(existing, backedUp, false) || backedUp.nlink !== 1) throw changedDestination()
    }
    try {
      await link(staged, target)
    } catch (error) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') throw changedDestination()
      throw new WorkspaceAccessError('This destination does not support a safe file export. Choose another folder.')
    }
    await verifyStage()
    const saved = (await inspectProjectTarget(parent.target, [filename])).info
    if (!sameVersion(stagedInfo, saved, false)) throw changedDestination()
    if (originalMoved) {
      const original = (await inspectProjectTarget(parent.target, [stageName, 'original'])).info
      if (!existing || !sameVersion(existing, original, false) || original.nlink !== 1) throw changedDestination()
      await unlink(backup)
      originalMoved = false
    }
    return { canceled: false, filename, bytes: saved.size }
  } catch (error) {
    if (stage && stageInfo && originalMoved) {
      try {
        // Re-link the displaced entry only if the original destination name
        // is empty. Otherwise preserve recovery data and expose its location.
        await verifyParent()
        const current = await inspectProjectTarget(parent.target, [path.basename(stage)])
        if (!sameEntry(stageInfo, current.info)) throw changedDestination()
        const backupPath = (await inspectProjectTarget(parent.target, [path.basename(stage), 'original'])).target
        await link(backupPath, target)
        await unlink(backupPath)
        originalMoved = false
      } catch {
        keepRecovery = true
        throw new WorkspaceAccessError('The save was interrupted. The previous file was kept in ' + stage + path.sep + 'original.')
      }
    }
    throw error
  } finally {
    await input.close()
    try {
      if (stage && stageInfo && !keepRecovery) {
        await verifyParent()
        const stageName = path.basename(stage)
        const current = await inspectProjectTarget(parent.target, [stageName])
        if (sameEntry(stageInfo, current.info)) {
          if (copyInfo) {
            const copied = await inspectProjectTarget(parent.target, [stageName, 'copy']).catch(() => undefined)
            if (copied && sameEntry(copyInfo, copied.info)) await unlink(copied.target)
          }
          await rmdir(stage)
        }
      }
    } catch { /* Leave an unknown/replaced path alone. */ }
    finally { reveal?.() }
  }
}

const artifactExtension = /\.(?:apk|aab|apks|ipa|appx|appxbundle|msix|msixbundle|deb|rpm|dmg|pkg|exe|dll|msi|com|sys|lnk|so|dylib|bin|obj|o|a|lib|wasm|class|jar|war|ear|zip|7z|rar|tar|gz|tgz|bz2|xz|zst|cab|iso|img|pdf|docx?|xlsx?|pptx?|odt|ods|odp|epub|rtf|sqlite3?|db|mdb|accdb|ttf|otf|woff2?|mp[34]|m4[av]|wav|flac|ogg|opus|aiff?|wma|wmv|webm|mov|avi|mkv|model|onnx|gguf|safetensors)$/i

/** Inspect bounded metadata and a small UTF-8 prefix only, without reading a
 * huge binary into app memory or opening the editor merely to detect its type. */
export async function inspectMarkdownFile(root: string, relative: unknown): Promise<MarkdownFileInfo> {
  const parts = parseProjectReference(relative)
  const name = parts.at(-1)
  if (!name) throw new WorkspaceAccessError('Choose a regular project file.')
  const before = await inspectProjectTarget(root, parts)
  if (!before.info.isFile() || before.info.nlink !== 1 || !Number.isSafeInteger(before.info.size)) {
    throw new WorkspaceAccessError('Only regular, unlinked project files can be opened.')
  }
  const size = before.info.size
  if (rasterMediaType(name) || sourcePreviewType(name) === 'svg') return { kind: 'image', size }
  if (size > maxEditorPreviewBytes || artifactExtension.test(name)) return { kind: 'artifact', size }
  const input = await open(before.target, constants.O_RDONLY | (process.platform === 'win32' ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK))
  try {
    const opened = await input.stat()
    if (!sameVersion(before.info, opened) || opened.nlink !== 1) throw changedSource()
    const prefix = Buffer.alloc(Math.min(8192, size))
    let read = 0
    while (read < prefix.length) {
      const { bytesRead } = await input.read(prefix, read, prefix.length - read, read)
      if (!bytesRead) throw changedSource()
      read += bytesRead
    }
    const latest = await inspectProjectTarget(root, parts)
    if (!sameVersion(opened, await input.stat()) || !sameVersion(opened, latest.info) || latest.info.nlink !== 1) throw changedSource()
    if (prefix.includes(0) || prefix.some(byte => byte < 32 && ![9, 10, 12, 13].includes(byte))) {
      return { kind: 'artifact', size }
    }
    try {
      // The prefix may end in the middle of a multibyte UTF-8 character.
      new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: size > prefix.length })
      if (prefix.subarray(0, 5).toString('ascii') === '%PDF-' ||
          prefix.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))) return { kind: 'artifact', size }
      return { kind: 'text', size }
    } catch { return { kind: 'artifact', size } }
  } finally { await input.close() }
}
