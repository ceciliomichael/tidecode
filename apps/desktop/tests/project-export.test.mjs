import assert from 'node:assert/strict'
import test from 'node:test'
import { createReadStream } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { link, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { exportProjectFile, inspectMarkdownFile } from '../electron/projects/projectExport.ts'

async function fixture(run) {
  const temp = await realpath(tmpdir())
  const directory = await mkdtemp(path.join(temp, 'tidecode-export-test-'))
  try {
    const root = path.join(directory, 'project')
    const destination = path.join(directory, 'downloads')
    await mkdir(root); await mkdir(destination)
    await run({ directory, root: await realpath(root), destination: await realpath(destination) })
  } finally {
    if (path.dirname(directory) === temp && path.basename(directory).startsWith('tidecode-export-test-')) {
      await rm(directory, { recursive: true, force: true })
    }
  }
}
function picker(target, override = {}) {
  return {
    chooseDestination: async () => target,
    confirmReplace: async () => false,
    authorize: () => {},
    ...override,
  }
}
async function hash(filename) {
  const result = createHash('sha256')
  for await (const chunk of createReadStream(filename)) result.update(chunk)
  return result.digest('hex')
}

test('large project artifact is saved byte-exact with bounded main-process copy, no source mutation or staging residue', async () => fixture(async ({root, destination}) => {
  const name = 'app release 測試.apk'
  const source = path.join(root, name), out = path.join(destination, name)
  const size = 82 * 1024 * 1024 + 137
  const file = await open(source, 'wx')
  const chunk = randomBytes(1024 * 1024)
  try {
    for (let at = 0; at < size; at += chunk.length) {
      chunk.writeUInt32LE(at, 0)
      const length = Math.min(chunk.length, size - at)
      await file.write(chunk, 0, length, at)
    }
  } finally { await file.close() }
  const before = await hash(source)
  assert.deepEqual(await inspectMarkdownFile(root, name), { kind: 'artifact', size })
  let suggestion
  const result = await exportProjectFile(root, name, { suggestedName: 'friendly.apk' }, picker(out, {
    chooseDestination: async name => { suggestion = name; return out },
  }))
  assert.equal(suggestion, 'friendly.apk')
  assert.deepEqual(result, { canceled: false, filename: name, bytes: size })
  assert.equal(await hash(out), before)
  assert.equal(await hash(source), before)
  assert.deepEqual(await readdir(destination), [name])
}))

test('classifies ordinary text, bounded UTF-8 prefixes, images, binary and explicit artifact extensions', async () => fixture(async ({root}) => {
  const entries = [
    ['README', 'Hello', 'text'],
    ['unicode.txt', 'x'.repeat(8191) + 'é🙂', 'text'],
    ['picture.svg', '<svg/>', 'image'],
    ['screenshot.png', Buffer.from([137, 80, 78, 71]), 'image'],
    ['document.pdf', '%PDF-1.4', 'artifact'],
    ['bundle.zip', 'not ZIP, but explicit artifact name', 'artifact'],
    ['script.ps1', 'Write-Output hi', 'text'],
    ['mystery', Buffer.from([31, 2, 0]), 'artifact'],
    ['unknown', '%PDF-1.5', 'artifact'],
    ['empty', '', 'text'],
  ]
  for (const [filename, bytes, kind] of entries) {
    await writeFile(path.join(root, filename), bytes)
    assert.deepEqual(await inspectMarkdownFile(root, filename), { kind, size: Buffer.byteLength(bytes) }, filename)
  }
  const large = await open(path.join(root, 'big.txt'), 'wx')
  try { await large.truncate(16 * 1024 * 1024 + 1) } finally { await large.close() }
  assert.equal((await inspectMarkdownFile(root, 'big.txt')).kind, 'artifact')
}))

test('invalid, missing, linked, folder, and escaping sources never open the native picker', async () => fixture(async ({root, directory, destination}) => {
  const outside = path.join(directory, 'outside.bin')
  await writeFile(outside, 'PRIVATE synthetic fixture')
  await mkdir(path.join(root, 'folder'))
  await link(outside, path.join(root, 'hardlink'))
  await symlink(directory, path.join(root, 'junction'), process.platform === 'win32' ? 'junction' : 'dir')
  let opened = 0
  const dialogs = picker(path.join(destination, 'out'), { chooseDestination: async () => { opened++; return undefined } })
  for (const relative of ['', '../outside.bin', outside, 'C:/bad', 'missing', 'folder', 'hardlink', 'junction/outside.bin']) {
    await assert.rejects(inspectMarkdownFile(root, relative))
    await assert.rejects(exportProjectFile(root, relative, {}, dialogs), relative)
  }
  assert.equal(opened, 0)
  assert.deepEqual(await readdir(destination), [])
}))

test('cancel, same-file and linked destination are nonmutating; name suggestion cannot redirect picker or disguise binary', async () => fixture(async ({root, destination}) => {
  const source = path.join(root, 'artifact.exe')
  await writeFile(source, 'fixture bytes')
  for (const suggestedName of ['../../outside.exe', 'fake.pdf', 'file\n.exe', 'file/other.exe']) {
    let actual
    assert.deepEqual(await exportProjectFile(root, 'artifact.exe', { suggestedName }, picker(undefined, {
      chooseDestination: async name => { actual = name; return undefined }
    })), { canceled: true })
    assert.equal(actual, 'artifact.exe')
  }
  await assert.rejects(exportProjectFile(root, 'artifact.exe', undefined, picker(source)), /different from the original/)
  const out = path.join(destination, 'linked.exe')
  await link(source, out)
  await assert.rejects(exportProjectFile(root, 'artifact.exe', undefined, picker(out)), /regular, unlinked/)
  assert.equal(await readFile(source, 'utf8'), 'fixture bytes')
  assert.equal(await readFile(out, 'utf8'), 'fixture bytes')
}))

test('overwrite requires confirmation, atomically publishes acknowledged replacement, and refuses changed destination', async () => fixture(async ({root, destination}) => {
  const source = path.join(root, 'artifact.zip'), out = path.join(destination, 'out.zip')
  await writeFile(source, 'new bytes')
  await writeFile(out, 'old bytes')
  assert.deepEqual(await exportProjectFile(root, 'artifact.zip', undefined, picker(out)), { canceled: true })
  assert.equal(await readFile(out, 'utf8'), 'old bytes')
  await assert.rejects(exportProjectFile(root, 'artifact.zip', undefined, picker(out, {
    confirmReplace: async () => { await writeFile(out, 'racing new version'); return true },
  })), /destination changed/i)
  assert.equal(await readFile(out, 'utf8'), 'racing new version')
  assert.deepEqual(await exportProjectFile(root, 'artifact.zip', undefined, picker(out, {
    confirmReplace: async filename => { assert.equal(filename, 'out.zip'); return true },
  })), { canceled: false, filename: 'out.zip', bytes: 9 })
  assert.equal(await readFile(out, 'utf8'), 'new bytes')
  assert.equal(await readFile(source, 'utf8'), 'new bytes')
  assert.deepEqual(await readdir(destination), ['out.zip'])
}))

test('rechecks source, parent and renderer authority after dialog, never writes to switched destination', async () => fixture(async ({root, directory, destination}) => {
  const source = path.join(root, 'file.pdf'), out = path.join(destination, 'out.pdf')
  await writeFile(source, 'old content')
  await assert.rejects(exportProjectFile(root, 'file.pdf', undefined, picker(out, {
    chooseDestination: async () => { await writeFile(source, 'changed content'); return out },
  })), /source file changed/i)
  assert.deepEqual(await readdir(destination), [])
  // Parent identity changes during overwrite confirmation.
  await writeFile(out, 'existing')
  const oldDestination = path.join(directory, 'downloads-old')
  await assert.rejects(exportProjectFile(root, 'file.pdf', undefined, picker(out, {
    confirmReplace: async () => {
      await rename(destination, oldDestination); await mkdir(destination)
      await writeFile(out, 'entirely different')
      return true
    },
  })), /destination changed/i)
  assert.equal(await readFile(out, 'utf8'), 'entirely different')
  assert.equal(await readFile(path.join(oldDestination,'out.pdf'), 'utf8'), 'existing')
  let authorized = true
  await assert.rejects(exportProjectFile(root, 'file.pdf', undefined, picker(out, {
    authorize: () => { if (!authorized) throw new Error('renderer closed') },
    chooseDestination: async () => { authorized = false; return out },
  })), /renderer closed/)
  assert.deepEqual(await readdir(destination), ['out.pdf'])
}))
