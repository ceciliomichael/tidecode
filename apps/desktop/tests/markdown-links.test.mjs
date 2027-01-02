import assert from 'node:assert/strict'
import { test } from 'node:test'
import { markdownWebUrl, resolveChatMarkdownTarget, resolveMarkdownTarget } from '../src/shared/markdownLinks.ts'

test('Markdown relative links resolve from document directory and stay inside project', () => {
  assert.deepEqual(resolveMarkdownTarget('docs/timeline/entry.md', '../index.md'), { kind: 'file', relative: 'docs/index.md', anchor: undefined })
  assert.deepEqual(resolveMarkdownTarget('docs/index.md', '/src/main.ts'), { kind: 'file', relative: 'src/main.ts', anchor: undefined })
  assert.deepEqual(resolveMarkdownTarget('docs/index.md', 'with%20spaces.md#chapter%20one'), { kind: 'file', relative: 'docs/with spaces.md', anchor: 'chapter one' })
  assert.deepEqual(resolveMarkdownTarget('docs/index.md', './index.md#title'), { kind: 'anchor', anchor: 'title' })
  assert.deepEqual(resolveMarkdownTarget('docs/index.md', '#another-heading'), { kind: 'anchor', anchor: 'another-heading' })
  assert.deepEqual(resolveMarkdownTarget('docs/index.md', '#'), { kind: 'anchor', anchor: '' })
  assert.deepEqual(resolveMarkdownTarget('docs/index.md', 'a%23b.png'), { kind: 'file', relative: 'docs/a#b.png', anchor: undefined })
})

test('Markdown project navigation refuses traversal and invalid paths', () => {
  for (const link of ['../../outside.md', '/../../outside.md', '%2e%2e/%2e%2e/outside.md',
    'a%2fb.md', 'a%5cb.md', 'C:/absolute.md', '../CON.md', 'foo. ', 'bad?query', 'bad%3Fname',
    'bad%00name.md', '%zz', '//server/share', 'file:///etc/passwd', 'javascript:alert(1)',
    'data:image/png,aaa', 'mailto:person@example.org', 'docs/']) {
    assert.equal(resolveMarkdownTarget('docs/index.md', link), undefined, link)
  }
})

test('Only explicit credential-free HTTP(S) links can be opened in system browser', () => {
  assert.equal(markdownWebUrl('https://example.org/path?q=hello%20there#section'), 'https://example.org/path?q=hello%20there#section')
  assert.deepEqual(resolveMarkdownTarget('README.md', 'http://example.org'), { kind: 'external', url: 'http://example.org/' })
  for (const link of ['https://user:password@example.org', 'https://example.org\\@untrusted.net',
    '//example.org', 'https:example.org', 'https://', ' https://example.org', 'https://a.com/a b',
    'https://a.com\n', 'javascript:alert(1)', 'file:///C:/Windows/', 'mailto:name@example.com']) {
    assert.equal(markdownWebUrl(link), undefined, link)
  }
})

test('Chat links use the owning project, allow local path forms and never escape', () => {
  const root = 'C:\\Projects\\Alpha Workspace'
  for (const link of ['build/app.apk', '@workspace/build/app.apk', '/build/app.apk',
    'C:/Projects/Alpha%20Workspace/build/app.apk', 'c:\\projects\\alpha workspace\\build\\app.apk',
    'file:///C:/Projects/Alpha%20Workspace/build/app.apk']) {
    assert.deepEqual(resolveChatMarkdownTarget(link, root), { kind: 'file', relative: 'build/app.apk', anchor: undefined }, link)
  }
  assert.deepEqual(resolveChatMarkdownTarget('docs/caf%C3%A9.md#caf%C3%A9', root), { kind: 'file', relative: 'docs/café.md', anchor: 'café' })
  assert.deepEqual(resolveChatMarkdownTarget('file:///home/me/work/notes.md', '/home/me/work'), { kind: 'file', relative: 'notes.md', anchor: undefined })
  assert.deepEqual(resolveChatMarkdownTarget('#caf%C3%A9', root), { kind: 'anchor', anchor: 'caf%C3%A9' })
  assert.deepEqual(resolveChatMarkdownTarget('https://example.org/docs', undefined), { kind: 'external', url: 'https://example.org/docs' })
  for (const link of ['../outside.md','@workspace/../outside.md','C:/Projects/Alpha Workspace/../outside.md',
    'C:/Projects/Alpha Workspace Other/build/app.apk','D:/app.apk','file:///C:/Windows/test.exe',
    'file://remote/share','\\\\remote\\share','//remote/share','%2e%2e/outside.md','a%2Fb.apk',
    'a%5Cb.apk','sandbox:/mnt/data/report.pdf','mailto:x@y.invalid','javascript:alert(1)','https://name:pw@example.org',
    'foo%00.md','CON.txt','%zz','path?query','build/']) {
    assert.equal(resolveChatMarkdownTarget(link, root).kind, 'blocked', link)
  }
  assert.equal(resolveChatMarkdownTarget('build/app.apk', undefined).kind, 'blocked')
})
