import { memo } from 'react'
import type { MarkdownProps } from '../components/ui/components/markdown/types'
import { LazyMarkdown } from './LazyMarkdown'
import { chatMarkdownHost } from '../components/chat/ChatMarkdownHost'

const numberedCode = { lineNumbers: true, lightweight: true }
const unnumberedCode = { lineNumbers: false, lightweight: true }

type ChatMarkdownProps = Omit<MarkdownProps, 'headingAnchors' | 'codeOptions' | 'showDiagramSource'> & { lineNumbers?: boolean }

/** Chat responses share the regular renderer, with optional provisional
 * syntax at the live tail and no section-link controls. Stable options let
 * memo skip already-settled activity messages when a neighboring tail grows.
 * Documents use LazyMarkdown directly and retain heading navigation. */
export const StreamingMarkdown = memo(function StreamingMarkdown({ lineNumbers = true, ...props }: ChatMarkdownProps) {
  return <LazyMarkdown {...props} host={chatMarkdownHost} codeOptions={lineNumbers ? numberedCode : unnumberedCode} headingAnchors={false} showDiagramSource={false} />
})
