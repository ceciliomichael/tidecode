import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { resolveChatMarkdownTarget } from '../../shared/markdownLinks'
import { MarkdownLink } from '../ui/components/markdown/typography/MarkdownTypography'
import { RemoteMarkdownImage } from '../ui/components/markdown/media/MarkdownMedia'
import type { MarkdownHost, MarkdownHostLinkProps, MarkdownHostImageProps } from '../ui/components/markdown/types'
import { createMarkdownImageBudget, WorkspaceMarkdownImage } from '../layout/WorkspaceMarkdownImage'
import type { WorkspaceProject } from '../../shared/projectWorkspace'
import styles from './ChatMarkdownHost.module.css'

/** Opens a file in the current view only if its originating project is still active. */
export const ChatMarkdownOpenHost = createContext<((projectId: string, path: string, anchor?: string) => boolean) | null>(null)

interface HostState {
  project?: WorkspaceProject
  active: boolean
  budget: ReturnType<typeof createMarkdownImageBudget>
}
const ProjectContext = createContext<HostState | null>(null)

export function ChatMarkdownProvider({ project, active, children }: { project?: WorkspaceProject; active: boolean; children: ReactNode }) {
  const budget = useMemo(() => createMarkdownImageBudget(), [project?.id])
  const state = useMemo(() => ({ project, active, budget }), [project, active, budget])
  return <ProjectContext.Provider value={state}>{children}</ProjectContext.Provider>
}

function ChatLink({ href, children, title, className, attachment, filename, 'aria-label': label, ...props }: MarkdownHostLinkProps) {
  const context = useContext(ProjectContext)
  const opener = useContext(ChatMarkdownOpenHost)
  const target = resolveChatMarkdownTarget(href, context?.project?.rootPath)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => { setNotice(''); setBusy(false) }, [href, context?.project?.id])
  if (target.kind === 'blocked') return <span className={styles.unavailable} title={target.reason} aria-description={target.reason}>{children}<span className={styles.reason}> ({target.reason})</span></span>
  if (target.kind === 'external') return <MarkdownLink {...props} href={target.url} title={title} className={className} aria-label={label}>{children}</MarkdownLink>
  if (target.kind === 'anchor') return <MarkdownLink {...props} href={'#' + target.anchor} title={title} className={className} aria-label={label}>{children}</MarkdownLink>
  const projectId = context?.project?.id
  async function activate() {
    if (!projectId || !context?.active || target.kind !== 'file' || busy) return
    const bridge = window.tidecodeProjects
    if (!bridge) { setNotice('Project file access is unavailable.'); return }
    setBusy(true); setNotice('')
    try {
      const info = await bridge.inspectMarkdownFile(projectId, target.relative)
      if (!info.ok) { setNotice(info.message); return }
      if (!attachment && info.value.kind !== 'artifact') {
        if (!opener?.(projectId, target.relative, target.anchor)) setNotice('Open this conversation’s project to view the file.')
        return
      }
      const result = await bridge.saveProjectFile(projectId, target.relative, filename ? { suggestedName: filename } : undefined)
      if (!result.ok) setNotice(result.message)
      else if (!result.value.canceled) setNotice('Saved ' + result.value.filename)
    } catch { setNotice('Unable to open or save this project file.') }
    finally { setBusy(false) }
  }
  return <span className={styles.inline}>
    <button type="button" className={[styles.fileLink, className].filter(Boolean).join(' ')}
      data-markdown-file={target.relative} aria-label={label} title={title ? title + ' · ' + target.relative : target.relative}
      disabled={busy || !context?.active} onClick={() => void activate()}>{children}</button>
    {notice && <span className={styles.reason} role="status"> ({notice})</span>}
  </span>
}

function ChatImage({ src, alt, title, preview, className }: MarkdownHostImageProps) {
  const context = useContext(ProjectContext)
  const target = resolveChatMarkdownTarget(src, context?.project?.rootPath)
  if (target.kind === 'external') return <RemoteMarkdownImage src={target.url} alt={alt} title={title} preview={preview} className={className}
    openOriginal={<MarkdownLink href={target.url}>Open original</MarkdownLink>} />
  if (target.kind !== 'file' || !context?.project) return <span className={styles.unavailable}>{alt || 'Image'} ({target.kind === 'blocked' ? target.reason : 'Image unavailable'})</span>
  return <WorkspaceMarkdownImage projectId={context.project.id} source="index.md" active={context.active}
    budget={context.budget} src={target.relative.split('/').map(encodeURIComponent).join('/')} alt={alt} title={title} preview={preview} />
}

export const chatMarkdownHost: MarkdownHost = { Link: ChatLink, Image: ChatImage }
