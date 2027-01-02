import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type { Components } from 'react-markdown'
import { resolveMarkdownTarget } from '../../shared/markdownLinks'
import { markdownMetadataRows, splitMarkdownDocument } from '../../shared/markdownDocument'
import { DiagramGallery } from '../ui/components/diagram/DiagramGallery'
import { LazyMarkdown as Markdown } from '../../shared/LazyMarkdown'
import { MarkdownHeading, MarkdownLink } from '../ui/components/markdown/typography/MarkdownTypography'
import { jumpToMarkdownFragment } from '../../shared/markdownFragment'
import { createMarkdownImageBudget, WorkspaceMarkdownImage, type MarkdownImageBudget } from './WorkspaceMarkdownImage'
import { Table } from '../ui/components/table/Table'
import compactMarkdown from '../../shared/CompactMarkdown.module.css'
import styles from './WorkspaceFilePreview.module.css'

export interface MarkdownPreviewScrollState {
  top: number
  appliedAnchor?: string
  appliedAnchorRequest?: number
}

interface WorkspaceFilePreviewProps {
  text: string
  projectId: string
  source: string
  active?: boolean
  scrollState?: MarkdownPreviewScrollState
  anchor?: string
  anchorRequest?: number
  onOpenPath: (relative: string, anchor?: string) => void
  onCacheBytes?: (bytes: number) => void
}

interface PreviewContextValue {
  projectId: string
  source: string
  active: boolean
  budget: MarkdownImageBudget
}
const PreviewContext = createContext<PreviewContextValue | null>(null)

// Stable renderer identities retain loaded images while the tab is warm.
const previewComponents: Components = {
  a: function PreviewLink({ node, href, children, ...props }) {
    const context = useContext(PreviewContext)
    const target = context && resolveMarkdownTarget(context.source, href)
    return target ? <MarkdownLink {...props} href={href}>{children}</MarkdownLink>
      : <span className={styles.blockedLink} title="Link unavailable in this project">{children}</span>
  },
  img: function LocalImage({ src, alt, title }) {
    const context = useContext(PreviewContext)
    return context ? <WorkspaceMarkdownImage {...context} src={typeof src === 'string' ? src : undefined} alt={alt} title={title} /> : null
  },
  // The generic SSUI copy-section button copies the renderer URL. Omit it here;
  // authored fragment links target the actual local document instead.
  h1: ({ node, ...props }) => <MarkdownHeading {...props} level={1} anchor={false} />,
  h2: ({ node, ...props }) => <MarkdownHeading {...props} level={2} anchor={false} />,
  h3: ({ node, ...props }) => <MarkdownHeading {...props} level={3} anchor={false} />,
  h4: ({ node, ...props }) => <MarkdownHeading {...props} level={4} anchor={false} />,
  h5: ({ node, ...props }) => <MarkdownHeading {...props} level={5} anchor={false} />,
  h6: ({ node, ...props }) => <MarkdownHeading {...props} level={6} anchor={false} />,
}

export function WorkspaceFilePreview({ text, projectId, source, active = true, scrollState, anchor, anchorRequest,
  onOpenPath, onCacheBytes }: WorkspaceFilePreviewProps) {
  const preview = useRef<HTMLElement>(null)
  const prefix = 'workspace-md-' + useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const internalScroll = useRef<MarkdownPreviewScrollState>({ top: 0 })
  const saved = scrollState ?? internalScroll.current
  const cacheReporter = useRef(onCacheBytes)
  cacheReporter.current = onCacheBytes
  const [budget] = useState(() => createMarkdownImageBudget(bytes => cacheReporter.current?.(bytes)))
  const [notice, setNotice] = useState('')
  const activeRef = useRef(active)
  activeRef.current = active
  const document = useMemo(() => splitMarkdownDocument(text), [text])
  const metadata = useMemo(() => document.metadata === undefined ? [] : markdownMetadataRows(document.metadata), [document.metadata])

  async function jump(fragment: string, focus = true, origin?: HTMLElement) {
    const area = preview.current
    if (!area) return false
    if (!await jumpToMarkdownFragment(area, fragment, { focus, origin, decoded: true })) return false
    saved.top = area.scrollTop
    return true
  }

  useLayoutEffect(() => {
    const area = preview.current
    if (!active || !area) return
    area.scrollTop = saved.top
    area.focus({ preventScroll: true })
  }, [active, saved])

  useLayoutEffect(() => {
    if (!active || anchor === undefined) return
    if (saved.appliedAnchor === anchor && saved.appliedAnchorRequest === anchorRequest) return
    // The heading might not exist until the guarded source read returns. Try
    // again on text changes, rather than marking unsuccessful navigation done.
    let cancelled = false
    let observer: MutationObserver | undefined
    const apply = async () => {
      if (cancelled) return
      const found = await jump(anchor)
      if (cancelled) return
      if (found) {
        saved.appliedAnchor = anchor
        saved.appliedAnchorRequest = anchorRequest
        setNotice('')
      } else if (text) setNotice('Section not found in this document.')
    }
    const area = preview.current
    if (area && !area.querySelector('[data-markdown-root]')) {
      observer = new MutationObserver(() => {
        if (!area.querySelector('[data-markdown-root]')) return
        observer?.disconnect()
        void apply()
      })
      observer.observe(area, { childList: true, subtree: true })
    } else void apply()
    return () => { cancelled = true; observer?.disconnect() }
  // jump only reads the current preview and its supplied scroll state.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, anchor, anchorRequest, text, saved])

  async function navigate(event: MouseEvent<HTMLElement>) {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null
    if (!link || !event.currentTarget.contains(link)) return
    // Never let a Markdown link navigate the privileged Electron renderer.
    // Middle-click follows the same deliberate route; right-click does not open.
    event.preventDefault()
    event.stopPropagation()
    if (!active || (event.button !== 0 && event.button !== 1)) return
    const target = resolveMarkdownTarget(source, link.getAttribute('href') ?? undefined)
    if (!target) return
    setNotice('')
    if (target.kind === 'anchor') {
      if (!await jump(target.anchor, true, target.anchor ? link : undefined)) setNotice('Section not found in this document.')
    } else if (target.kind === 'file') {
      try {
        const bridge = window.tidecodeProjects
        if (!bridge) { setNotice('Project file access is unavailable.'); return }
        const info = await bridge.inspectMarkdownFile(projectId, target.relative)
        if (!activeRef.current) return
        if (!info.ok) { setNotice(info.message); return }
        if (info.value.kind !== 'artifact') onOpenPath(target.relative, target.anchor)
        else {
          const result = await bridge.saveProjectFile(projectId, target.relative)
          if (!result.ok) setNotice(result.message)
          else if (!result.value.canceled) setNotice('Saved ' + result.value.filename)
        }
      } catch { setNotice('Unable to open or save this project file.') }
    } else {
      try {
        const result = await window.tidecodeProjects?.openMarkdownWebLink?.(projectId, target.url)
        if (!result?.ok) setNotice(result?.message ?? 'Could not open this web link.')
      } catch { setNotice('Could not open this web link.') }
    }
  }

  return <div className={styles.frame}>
    <section ref={preview} className={styles.markdown + ' ' + compactMarkdown.container} data-workspace-edge-fade aria-label={active ? "Markdown preview" : undefined} tabIndex={active ? 0 : -1}
      onScroll={event => { if (active) saved.top = event.currentTarget.scrollTop }}
      onClickCapture={event => { void navigate(event) }} onAuxClickCapture={event => { void navigate(event) }}
      onDragStart={event => { if (event.target instanceof Element && event.target.closest('a[href]')) event.preventDefault() }}>
      {document.metadata !== undefined && <aside className={styles.metadata + ' ' + compactMarkdown.prose} aria-label="Document metadata">
        <Table columns={['Property', 'Value']} density="compact" aria-label="Document properties">
          {metadata.map((field, index) => <tr key={index}>
            <th scope="row">{field.key}</th>
            <td>{field.value}</td>
          </tr>)}
        </Table>
      </aside>}
      <PreviewContext.Provider value={{ projectId, source, active, budget }}>
        <DiagramGallery>
          <Markdown content={document.body} idPrefix={prefix} size="md" variant="compact" className={compactMarkdown.prose} extensions={{ directives: false }}
            taskListMode="readonly" codeOptions={{ lineNumbers: true }} showDiagramSource={false} components={previewComponents} />
        </DiagramGallery>
      </PreviewContext.Provider>
      {notice && <p className={styles.previewNotice} role="status">{notice}</p>}
    </section>
  </div>
}
