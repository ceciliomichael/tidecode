import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectHeadings, decodeMarkdownFragment } from '../src/components/ui/components/markdown/parser/headings.ts'
import { findMarkdownFragment } from '../src/shared/markdownFragment.ts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

const heading = (...text) => ({ type: 'heading', depth: 2, children: text.map(value => ({ type: 'text', value })) })
const link = url => ({ type: 'link', url })

test('headings and reference destinations share a unique Markdown-block namespace', () => {
  const first = heading('Café')
  const second = heading('Cafe\u0301')
  const third = heading('Café-2')
  const literal = link('#caf%C3%A9')
  const duplicate = link('#caf%C3%A9-2')
  const definition = { type: 'definition', url: '#CAFÉ-2-2' }
  const external = link('https://example.org/#Café')
  const otherFile = link('other.md#Café')
  const missing = link('#missing')
  const empty = link('#')
  const invalid = link('#%00')
  const all = { type: 'root', children: [first, second, third, literal, duplicate, definition, external, otherFile, missing, empty, invalid] }

  assert.deepEqual(collectHeadings(all, 'chat-a-h-').map(value => value.id), ['chat-a-h-café', 'chat-a-h-café-2', 'chat-a-h-café-2-2'])
  assert.deepEqual(first.data.hProperties, { id: 'chat-a-h-café', 'data-md-heading': 'café' })
  assert.equal(literal.url, '#chat-a-h-caf%C3%A9')
  assert.equal(duplicate.url, '#chat-a-h-caf%C3%A9-2')
  assert.equal(definition.url, '#chat-a-h-caf%C3%A9-2-2')
  for (const [node,url] of [[external,'https://example.org/#Café'], [otherFile,'other.md#Café'], [missing,'#missing'], [empty,'#'], [invalid,'#%00']]) assert.equal(node.url, url)
})

test('encoded fragments accept UTF-8 but reject invalid encodings and controls', () => {
  assert.equal(decodeMarkdownFragment('%E6%97%A5%E6%9C%AC%E8%AA%9E'), '日本語')
  assert.equal(decodeMarkdownFragment('Section%20one'), 'Section one')
  assert.equal(decodeMarkdownFragment(''), '')
  for (const fragment of ['%zz', '%E0%A4%A', '%00', '%0A', '%7f']) assert.equal(decodeMarkdownFragment(fragment), undefined)
})

test('real Markdown renderer emits scoped clickable reference and encoded heading links', () => {
  const rewrite = () => root => { collectHeadings(root, 'ss-fixture-h-') }
  const markup = renderToStaticMarkup(createElement(ReactMarkdown, {
    remarkPlugins: [remarkGfm, rewrite],
    children: '[Reference][sec] [Unicode](#caf%C3%A9) [Duplicate](#repeat-2)\n\n[sec]: #section-one\n\n## Section one\n\n## Café\n\n## Repeat\n\n## Repeat'
  }))
  assert.match(markup, /href="#ss-fixture-h-section-one">Reference<\/a>/)
  assert.match(markup, /href="#ss-fixture-h-caf%C3%A9">Unicode<\/a>/)
  assert.match(markup, /href="#ss-fixture-h-repeat-2">Duplicate<\/a>/)
  assert.match(markup, /id="ss-fixture-h-café" data-md-heading="café"/)
  assert.match(markup, /id="ss-fixture-h-repeat-2" data-md-heading="repeat-2"/)
})

test('lookup distinguishes block scope, explicit footnotes and duplicate slugs', () => {
  const outer = { matches: () => true, querySelectorAll: () => [foreign, first, second, footnote] }
  const first = { id: 'a-h-title', dataset: { mdHeading: 'title' }, closest: () => outer }
  const second = { id: 'a-h-title-2', dataset: { mdHeading: 'title-2' }, closest: () => outer }
  const footnote = { id: 'a-f-fn-note', dataset: {}, closest: () => outer }
  const foreign = { id: 'b-h-title', dataset: { mdHeading: 'title' }, closest: () => ({}) }
  assert.equal(findMarkdownFragment(outer, 'title'), first)
  assert.equal(findMarkdownFragment(outer, 'TITLE-2'), second)
  assert.equal(findMarkdownFragment(outer, 'a-h-title-2'), second)
  assert.equal(findMarkdownFragment(outer, 'a-f-fn-note'), footnote)
  assert.equal(findMarkdownFragment(outer, 'b-h-title'), undefined)
})
