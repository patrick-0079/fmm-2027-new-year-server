import { createHash, randomUUID } from 'node:crypto'
import { mkdir, open, link, unlink, lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { PublicError, requireValue } from './history.mjs'

// A verified, private file is never exposed as a static HTTP resource.
export async function download(folder, session, name, signal, emit) {
  requireValue(typeof name === 'string' && /^garden-\d{10,16}-[a-f0-9]{8}\.sqlite$/.test(name))
  const dir = join(folder, 'downloads')
  await mkdir(dir, { mode: 0o700, recursive: true })
  const st = await lstat(dir)
  requireValue(
    st.isDirectory() && (process.platform === 'win32' || (st.uid === process.getuid() && !(st.mode & 0o077))),
    '本机下载目录权限异常'
  )
  const temp = join(dir, '.' + randomUUID() + '.part')
  const final = join(dir, name)
  // Before spending any SSH bandwidth, reject an existing destination. The final
  // link still enforces no-overwrite if another file appears during transfer.
  const exists = await lstat(final).then(
    () => true,
    (e) => {
      if (e.code === 'ENOENT') return false
      throw e
    }
  )
  requireValue(!exists, '已有同名备份，未覆盖本机文件')
  requireValue(!signal.aborted, '下载已取消')
  const file = await open(temp, 'wx', 0o600)
  const generation = session.session
  const hash = createHash('sha256')
  let size = 0,
    offset = 0,
    digest = ''
  const invalid = '备份内容不完整或已更换，未保留不完整副本'
  try {
    for (;;) {
      requireValue(!signal.aborted, '下载已取消')
      const part = await session.backup(name, offset, generation)
      requireValue(
        !signal.aborted && session.session === generation && session.unlocked,
        '下载已取消或权限已锁定'
      )
      if (!offset) {
        size = part.size
        digest = part.sha256
        requireValue(
          Number.isSafeInteger(size) && size > 0 && size <= 16 * 1024 ** 3 && /^[a-f0-9]{64}$/.test(digest),
          invalid
        )
      }
      requireValue(
        part.size === size &&
          part.offset === offset &&
          typeof part.data === 'string' &&
          part.data.length <= 65536,
        invalid
      )
      const data = Buffer.from(part.data, 'base64')
      requireValue(data.length > 0 && data.length <= 49152 && offset + data.length <= size, invalid)
      hash.update(data)
      await file.writeFile(data)
      offset += data.length
      requireValue(part.eof === (offset === size), invalid)
      emit('progress', { name, offset, size })
      if (part.eof) break
    }
    requireValue(hash.digest('hex') === digest, invalid)
    await file.sync()
    await file.close()
    requireValue(!signal.aborted && session.session === generation && session.unlocked, '下载已取消')
    await link(temp, final)
    return '已校验 SHA-256，备份已保存至本机私有 downloads 目录'
  } catch (e) {
    if (e.code === 'EEXIST') throw new PublicError('已有同名备份，未覆盖本机文件')
    throw e
  } finally {
    await file.close().catch(() => {})
    await unlink(temp).catch(() => {})
    emit('progress', {})
  }
}
