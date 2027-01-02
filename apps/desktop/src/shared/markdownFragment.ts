import { decodeMarkdownFragment, slug } from '../components/ui/components/markdown/parser/headings.ts'

const markdownRoot = '[data-markdown-root]'
const navigationRequests = new WeakMap<HTMLElement, object>()

/** Match one target within this actual Markdown block, never another mounted
 * chat or editor tab. Heading slugs are explicit metadata, not guessed from
 * React's per-instance ID. Footnotes resolve through their actual ID. */
export function findMarkdownFragment(scope: HTMLElement, fragment: string): HTMLElement | undefined {
  const targets = Array.from(scope.querySelectorAll<HTMLElement>('[id]'))
  const eligible = scope.matches(markdownRoot)
    ? targets.filter(element => element.closest(markdownRoot) === scope)
    : targets
  return eligible.find(element => element.id === fragment)
    ?? eligible.find(element => element.dataset.mdHeading === fragment)
    ?? eligible.find(element => element.dataset.mdHeading === slug(fragment))
}

function stillMounted(area: HTMLElement, target: HTMLElement) {
  return area.isConnected && target.isConnected && area.contains(target)
}

function hiddenPanels(target: HTMLElement, scope: HTMLElement): HTMLElement[] {
  const parents: HTMLElement[] = []
  for (let element = target.parentElement; element && scope.contains(element); element = element.parentElement) {
    if (
      element.matches('[role="tabpanel"][hidden]') ||
      element.matches('[role="region"][aria-hidden="true"][inert]')
    ) parents.unshift(element)
  }
  return parents
}

function panelControl(panel: HTMLElement, scope: HTMLElement) {
  const label = panel.getAttribute('aria-labelledby')
  if (!label || !panel.id) return undefined
  const button = Array.from(scope.querySelectorAll<HTMLButtonElement>('button[id]'))
    .find(candidate => candidate.id === label && candidate.getAttribute('aria-controls') === panel.id)
  if (!button || button.disabled) return undefined
  const isTab = panel.getAttribute('role') === 'tabpanel'
  if (isTab && button.getAttribute('role') === 'tab' && button.getAttribute('aria-selected') === 'false') return button
  if (!isTab && button.getAttribute('aria-expanded') === 'false') return button
  return undefined
}

// React updates the ARIA and CSS state after its event handlers complete.
// Accordion content also has a size transition, so scroll only after it settles.
const nextTask = () => new Promise<void>(resolve => window.setTimeout(resolve, 0))

async function revealPanel(panel: HTMLElement, scope: HTMLElement): Promise<boolean> {
  const control = panelControl(panel, scope)
  if (!control) return false
  control.click()
  await nextTask()
  if (panel.hidden || panel.inert || panel.getAttribute('aria-hidden') === 'true') return false
  // Read the updated layout before collecting running transitions.
  panel.getBoundingClientRect()
  const animations = panel.getAnimations?.() ?? []
  if (animations.length) {
    await Promise.race([
      Promise.allSettled(animations.map(animation => animation.finished)),
      new Promise<void>(resolve => window.setTimeout(resolve, 450)),
    ])
  }
  return true
}

export interface MarkdownFragmentNavigation {
  /** Link element for in-message navigation; omitted for opening a document
   * at a section passed by the workspace router. */
  origin?: HTMLElement
  focus?: boolean
  /** Workspace target resolution already decodes hrefs. */
  decoded?: boolean
}

/** Navigate to a local Markdown section. Return false for an unavailable
 * target so the host can report it rather than changing Electron's URL. */
export async function jumpToMarkdownFragment(
  area: HTMLElement,
  fragment: string,
  options: MarkdownFragmentNavigation = {},
): Promise<boolean> {
  const request = {}
  navigationRequests.set(area, request)
  const current = () => navigationRequests.get(area) === request
  const originScope = options.origin?.closest<HTMLElement>(markdownRoot)
  if (options.origin && !originScope) return false
  const scope = originScope ?? area
  if (!area.contains(scope)) return false
  const decoded = options.decoded ? fragment : decodeMarkdownFragment(fragment)
  if (decoded === undefined || /[\u0000-\u001f\u007f]/.test(decoded)) return false
  if (!decoded) {
    area.scrollTop = scope === area ? 0 : area.scrollTop + scope.getBoundingClientRect().top - area.getBoundingClientRect().top - 16
    return true
  }
  const target = findMarkdownFragment(scope, decoded)
  if (!target) return false
  for (const panel of hiddenPanels(target, scope)) {
    if (!current()) return true // A newer deliberate navigation superseded this one.
    if (!stillMounted(area, target)) return false
    const revealed = await revealPanel(panel, scope)
    if (!current()) return true
    if (!revealed) return false
  }
  if (!current()) return true
  if (!stillMounted(area, target) || target.closest('[hidden], [inert], [aria-hidden="true"]') || target.getClientRects().length === 0) return false
  if (options.focus !== false) {
    if (!target.hasAttribute('tabindex') && target.tabIndex < 0) target.tabIndex = -1
    target.focus({ preventScroll: true })
  }
  area.scrollTop += target.getBoundingClientRect().top - area.getBoundingClientRect().top - 16
  return true
}
