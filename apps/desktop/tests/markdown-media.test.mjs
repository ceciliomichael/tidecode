import assert from 'node:assert/strict'
import { test } from 'node:test'
import { remoteMarkdownMediaUrl } from '../src/components/ui/components/markdown/parser/security.ts'

test('Remote Markdown media accepts only explicit credential-free HTTP(S) URLs', () => {
  assert.equal(remoteMarkdownMediaUrl('https://fixture.invalid/video.mp4?v=2'), 'https://fixture.invalid/video.mp4?v=2')
  assert.equal(remoteMarkdownMediaUrl('http://example.invalid/image%20name.png'), 'http://example.invalid/image%20name.png')
  for (const src of [undefined, '', 'assets/image.png', '/image.png', '//remote.invalid/image.png',
    'https:remote.invalid/image.png', 'https://name:secret@remote.invalid/image.png',
    'https://remote.invalid\\@other.invalid/image.png', 'https://remote.invalid/a b.png',
    'https://remote.invalid/\nimage.png', 'https://', 'file:///C:/secret.png',
    'data:image/png,xxx', 'blob:test', 'javascript:alert(1)', 'sandbox:/mnt/data/photo.png',
    'ftp://remote.invalid/image.png', ' https://remote.invalid/image.png']) {
    assert.equal(remoteMarkdownMediaUrl(src), undefined, String(src))
  }
})
