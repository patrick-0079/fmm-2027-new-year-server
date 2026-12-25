// Node test codec for the checked-in protocol fixtures. No browser or game engine required.
import catalog from '../../protocol/catalog.json' with { type: 'json' }
const surfaces = catalog.surfaces
const check = (ok) => {
  if (!ok) throw Error('无效服饰图案')
}
export function packPixels(pixels) {
  const keys = Object.keys(pixels)
  const n = keys.length
  if (!n) return new Uint8Array()
  check(n <= 256)
  const mode = n <= 32 ? 0 : n < 256 ? 1 : 2
  const data = new Uint8Array(1 + (mode === 1 ? 32 : 0) + (mode === 0 ? 4 : 3) * n)
  data[0] = mode
  let p = mode === 1 ? 33 : 1
  for (const key of keys) {
    const index = Number(key),
      rgb = pixels[index]
    check(
      Number.isInteger(index) &&
        index >= 0 &&
        index <= 255 &&
        String(index) === key &&
        Number.isInteger(rgb) &&
        rgb >= 0 &&
        rgb <= 0xffffff
    )
    if (mode === 0) data[p++] = index
    else if (mode === 1) data[1 + (index >> 3)] |= 1 << (index & 7)
    data[p++] = rgb >>> 16
    data[p++] = rgb >>> 8
    data[p++] = rgb
  }
  return data
}
export function unpackPixels(data) {
  const grid = new Uint32Array(256)
  if (!data.length) return grid
  const mode = data[0]
  let p = 1
  function read(i) {
    check(p + 3 <= data.length)
    grid[i] = 1 + ((data[p++] << 16) | (data[p++] << 8) | data[p++])
  }
  if (mode === 0) {
    check(data.length >= 5 && data.length <= 129 && data.length % 4 === 1)
    let last = -1
    while (p < data.length) {
      const i = data[p++]
      check(i > last)
      read(i)
      last = i
    }
  } else if (mode === 1) {
    check(data.length >= 132 && data.length <= 798)
    p = 33
    for (let i = 0; i < 256; i++) if (data[1 + (i >> 3)] & (1 << (i & 7))) read(i)
  } else {
    check(mode === 2 && data.length === 769)
    for (let i = 0; i < 256; i++) read(i)
  }
  check(p === data.length)
  return grid
}
export function pixelsOf(grid) {
  const result = {}
  for (let i = 0; i < 256; i++) if (grid[i]) result[i] = grid[i] - 1
  return result
}
export function separate(dress, previous) {
  const designs = {
    ...dress.look.designs,
  }
  const slots = surfaces.map((key) => {
    const part = designs[key]
    if (!part) return new Uint8Array()
    designs[key] = {
      ...part,
      pixels: {},
    }
    const old = previous?.look.designs[key]
    if (old && Object.keys(part.pixels).length && JSON.stringify(old.pixels) === JSON.stringify(part.pixels))
      return null
    return packPixels(part.pixels)
  })
  const bytes = new Uint8Array(slots.reduce((acc, q) => acc + 2 + (q?.length ?? 0), 0))
  const view = new DataView(bytes.buffer)
  let p = 0
  for (const slot of slots) {
    view.setUint16(p, slot?.length ?? 65535, true)
    p += 2
    if (slot) {
      bytes.set(slot, p)
      p += slot.length
    }
  }
  return {
    bytes,
    dress: {
      ...dress,
      look: {
        ...dress.look,
        designs,
      },
    },
  }
}
export function readBlocks(data, offset) {
  const view = new DataView(data.buffer, data.byteOffset, data.length)
  const blocks = surfaces.map(() => {
    const n = view.getUint16(offset, true)
    offset += 2
    check(n <= 798 && offset + n <= data.length)
    const block = data.subarray(offset, offset + n)
    offset += n
    return block
  })
  return {
    blocks,
    offset,
  }
}
function combine(base, grids) {
  const designs = {
    ...base.look.designs,
  }
  for (const [i, key] of surfaces.entries()) {
    const grid = grids[i],
      fabric = designs[key]
    if (!grid) continue
    if (!fabric) throw Error('服饰部位不存在')
    designs[key] = {
      ...fabric,
      pixels: pixelsOf(grid),
    }
  }
  return {
    ...base,
    look: {
      ...base.look,
      designs,
    },
  }
}
export function restoreOwn(base, blocks) {
  return combine(
    base,
    blocks.map((b) => (b.length ? unpackPixels(b) : undefined))
  )
}
const limit = (2 * 1024 * 1024) / (256 * 4)
function key(id, i, revision) {
  return id + '/' + i + '/' + revision
}
export class PictureCache {
  cache = new Map()
  peers = new Map()
  hits = 0
  misses = 0
  pending = 0
  get(k) {
    const grid = this.cache.get(k)
    if (grid) {
      this.cache.delete(k)
      this.cache.set(k, grid)
    }
    return grid
  }
  render(id, peer) {
    return combine(
      peer.base,
      peer.versions.map((v, i) => (v ? this.get(key(id, i, v)) : undefined))
    )
  }
  observe(id, base, versions, now) {
    this.leave(id)
    check(versions.length === 5)
    const missing = versions.map((v, i) => {
      check(Number.isInteger(v) && v >= 0 && v <= 0xffffffff)
      if (!v) return 0
      check(!!base.look.designs[surfaces[i]])
      if (this.cache.has(key(id, i, v))) {
        this.hits++
        return 0
      }
      this.misses++
      this.pending++
      return v
    })
    const peer = {
      base,
      versions,
      missing,
      since: now,
      retry: 0,
    }
    this.peers.set(id, peer)
    return versions.some(Boolean) ? this.render(id, peer) : base
  }
  repaint(id, versions, now) {
    const peer = this.peers.get(id)
    if (peer) return this.observe(id, peer.base, versions, now)
  }
  requests(now) {
    const wants = []
    if (this.pending)
      for (const [id, peer] of this.peers) {
        if (peer.retry > now || !peer.missing.some(Boolean)) continue
        wants.push([id, [...peer.missing]])
        peer.retry = now + 5200
        if (wants.length === 24) break
      }
    return wants
  }
  receive({ id, versions, blocks }) {
    const peer = this.peers.get(id)
    if (!peer) return
    let changed = false
    for (const [i, version] of versions.entries()) {
      if (!version || peer.missing[i] !== version) continue
      check(!!blocks[i].length)
      const grid = unpackPixels(blocks[i])
      if (this.cache.size >= limit) this.cache.delete(this.cache.keys().next().value)
      this.cache.set(key(id, i, version), grid)
      this.pending--
      peer.missing[i] = 0
      changed = true
    }
    if (changed) return this.render(id, peer)
  }
  oldest(now) {
    let age = 0
    if (this.pending) {
      for (const peer of this.peers.values())
        if (peer.missing.some(Boolean)) age = Math.max(age, now - peer.since)
    }
    return age
  }
  leave(id) {
    const peer = this.peers.get(id)
    if (peer) this.pending -= peer.missing.filter(Boolean).length
    this.peers.delete(id)
  }
  clear() {
    this.peers.clear()
    this.cache.clear()
    this.pending = 0
  }
}
