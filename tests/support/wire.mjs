// Node test codec for the checked-in protocol fixtures. No browser or game engine required.
import { readIce } from './snow/protocol.mjs'
import { encode, decode } from '@msgpack/msgpack'
import catalog from '../../protocol/catalog.json' with { type: 'json' }
const boxes = catalog.supplies
import { separate, restoreOwn, readBlocks } from './art.mjs'
import { checked, view, seal } from './binary.mjs'
import { compact, games } from './short.mjs'
import { Blocks } from './packed.mjs'
export { crc32 } from './binary.mjs'
export function command(value, pose, previous) {
  const short = compact(value, pose)
  if (short) return short
  const q = value
  let art
  if (q.type === 'go' && q.command?.type === 'dress') {
    const split = separate(q.command.dress, previous)
    art = split.bytes
    value = {
      ...q,
      command: {
        ...q.command,
        dress: split.dress,
      },
    }
  }
  const body = encode(value, {
    ignoreUndefined: true,
    maxDepth: 14,
  })
  const length = body.length + 5 + (art ? art.length + 1 : 0) + (pose ? pose.length - 3 : 0)
  if (length > 24 * 1024) throw Error('消息太长')
  const data = new Uint8Array(length)
  let p = 0
  if (pose) {
    if (q.type !== 'go' || (pose.length !== 17 && pose.length !== 27)) throw Error('无效位置合包')
    data[p++] = 0x61
    data.set(pose.subarray(0, -4), p)
    p += pose.length - 4
  }
  if (art) {
    data[p++] = 0x62
    data.set(art, p)
    p += art.length
  }
  data[p++] = 0x60
  data.set(body, p)
  return seal(data)
}
function int24(data, offset, value) {
  const n = Math.round(value)
  data[offset] = n
  data[offset + 1] = n >> 8
  data[offset + 2] = n >> 16
}
const fieldLimit = 2 ** 40
export function move(pose, meadow = false) {
  const data = new Uint8Array(meadow ? 27 : 17)
  data[0] = (meadow ? 0x44 : 0x40) | Number(pose.crouching) | (Number(pose.grounded) << 1)
  const yaw = Math.atan2(Math.sin(pose.yaw), Math.cos(pose.yaw))
  if (meadow) {
    const v = view(data)
    v.setFloat64(1, pose.x, true)
    v.setFloat64(9, pose.z, true)
  } else {
    int24(data, 1, pose.x * 1000)
    int24(data, 4, pose.z * 1000)
  }
  int24(data, meadow ? 17 : 7, pose.y * 1000)
  int24(data, meadow ? 20 : 10, yaw * 100000)
  return seal(data)
}
export function snowInput(key, seq, flags, yaw, pitch) {
  const packet = new Uint8Array(16),
    v = view(packet)
  packet[0] = 0x71
  v.setUint32(1, key, true)
  v.setUint16(5, seq, true)
  packet[7] = flags
  v.setInt16(8, Math.round(Math.atan2(Math.sin(yaw), Math.cos(yaw)) * 10000), true)
  v.setInt16(10, Math.round(Math.max(-1.24, Math.min(1.24, pitch)) * 10000), true)
  return seal(packet)
}
export class Decoder {
  blocks = new Blocks()
  listing
  decodedLength = 0
  baseline = new Map()
  forget(id) {
    this.baseline.delete(id)
  }
  read(data) {
    let body = this.blocks.read(checked(data, 2 * 1024 * 1024))
    let repeated
    if (body[0] === 0x79) {
      const last = this.listing
      if (
        !last ||
        body.byteLength !== 10 ||
        last.game !== body[1] ||
        last.request !== view(body).getUint32(2, true)
      )
        throw Error('缺少对应的房间列表')
      repeated = view(body).getUint32(6, true)
      body = last.body
    }
    this.decodedLength = body.byteLength + 4
    const v = view(body)
    if (body[0] === 0x78 && body.length === 13) {
      const at = Number(v.getBigUint64(5, true))
      if (!Number.isSafeInteger(at)) throw Error('时间戳错误')
      return {
        type: 'control',
        value: {
          type: 'pong',
          at,
          ts: v.getUint32(1, true),
        },
      }
    }
    if (body[0] === 0x72)
      return {
        type: 'control',
        value: readIce(v),
      }
    if (body[0] === 0x63) {
      const id = v.getUint16(1, true)
      const versions = Array.from(
        {
          length: 5,
        },
        (_, i) => v.getUint32(3 + 4 * i, true)
      )
      const { blocks, offset } = readBlocks(body, 23)
      if (
        !id ||
        id > 768 ||
        offset !== body.length ||
        !versions.some(Boolean) ||
        versions.some((ver, i) => !!ver !== !!blocks[i].length)
      )
        throw Error('图案版本错误')
      return {
        type: 'control',
        value: {
          type: 'picture',
          id,
          versions,
          blocks,
        },
      }
    }
    if (body[0] === 0x60 || body[0] === 0x62) {
      const own = body[0] === 0x62 ? readBlocks(body, 1) : undefined
      const offset = own?.offset ?? 0
      if (body[offset] !== 0x60) throw Error('缺少服饰信息')
      const value = decode(body.subarray(offset + 1), {
        maxStrLength: 4096,
        maxMapLength: 512,
        maxArrayLength: 1024,
        maxBinLength: 0,
        maxExtLength: 0,
      })
      if (!value || typeof value !== 'object' || !('type' in value)) throw Error('无效游戏消息')
      if (value.type === 'welcome') this.listing = undefined
      if (value.type === 'arcade' && 'op' in value && value.op === 'list') {
        const row = value
        const game = typeof row.game === 'string' ? games.indexOf(row.game) : -1
        if (
          game < 0 ||
          !Array.isArray(row.rooms) ||
          typeof row.request !== 'number' ||
          row.request >>> 0 !== row.request
        )
          throw Error('房间列表格式错误')
        if (repeated !== undefined) {
          const size = (n) => (n <= 127 ? 1 : n <= 255 ? 2 : n <= 65535 ? 3 : 5)
          this.decodedLength += size(repeated) - size(row.request)
          row.request = repeated
        }
        this.listing =
          body.byteLength <= 65535
            ? {
                body: repeated === undefined ? new Uint8Array(body) : body,
                game,
                request: row.request,
              }
            : undefined
      }
      if (own) {
        if (value.type !== 'welcome') throw Error('无效个人图案')
        const { profile } = value
        profile.dress = restoreOwn(profile.dress, own.blocks)
      }
      if (value.type === 'zone' || value.type === 'welcome') {
        this.baseline.clear()
        this.blocks.clear()
      }
      return {
        type: 'control',
        value: value,
      }
    }
    if (body[0] === 0x55) {
      if (body.length < 73 || body.length > 9 + 100 * 64 || (body.length - 9) % 64 !== 0)
        throw Error('烟花帧长度错误')
      const at = Number(v.getBigUint64(1, true))
      if (!Number.isSafeInteger(at)) throw Error('时间戳错误')
      const seen = new Set(),
        shots = []
      for (let i = 9; i < body.length; i += 64) {
        const id = v.getUint16(i, true),
          item = body[i + 2] === 255 ? 'snowball' : boxes[body[i + 2]],
          mount = body[i + 3]
        if (
          !id ||
          id > 768 ||
          seen.has(id) ||
          !item ||
          item === 'sparkler' ||
          mount > 2 ||
          (item === 'snowball' && mount !== 0)
        )
          throw Error('烟花帧错误')
        seen.add(id)
        const point = (n) => ({
          x: v.getFloat64(n, true),
          y: v.getFloat64(n + 8, true),
          z: v.getFloat64(n + 16, true),
        })
        const flight = {
          item,
          pos: point(i + 4),
          velocity: point(i + 28),
          yaw: v.getFloat64(i + 52, true),
          seed: v.getUint32(i + 60, true),
          ...(mount
            ? {
                mount: mount === 1 ? 'wall' : 'ceiling',
              }
            : {}),
        }
        const { pos: p, velocity: s, yaw } = flight
        if (!(
          Math.abs(p.x) <= fieldLimit &&
          Math.abs(p.y) <= 40 &&
          Math.abs(p.z) <= fieldLimit &&
          Math.hypot(s.x, s.y, s.z) < 64 &&
          Number.isFinite(yaw)
        ))
          throw Error('烟花参数错误')
        shots.push([
          id,
          {
            type: 'launch',
            flight,
          },
        ])
      }
      const value =
        shots.length === 1
          ? {
              type: 'event',
              at,
              id: shots[0][0],
              event: shots[0][1],
            }
          : {
              type: 'volley',
              at,
              shots,
            }
      return {
        type: 'control',
        value: value,
      }
    }
    const short = body[0] >= 0x58 && body[0] <= 0x5b
    const meadow = short ? Boolean(body[0] & 1) : body[0] === 0x52 || body[0] === 0x56
    const full = short ? !(body[0] & 2) : body[0] === 0x51 || body[0] === 0x52
    if (
      (!short && !full && body[0] !== 0x54 && body[0] !== 0x56) ||
      body.length < 9 ||
      body.length > 9 + 100 * ((meadow ? 25 : 13) + Number(short))
    )
      throw Error('位置帧错误')
    const at = Number(v.getBigUint64(1, true))
    if (!Number.isSafeInteger(at)) throw Error('时间戳错误')
    const next = full ? new Map() : new Map(this.baseline)
    const positions = []
    const seen = new Set()
    let i = 9,
      last = 0
    while (i < body.length) {
      let flags
      if (short) {
        const h = v.getUint8(i++),
          step = h >>> 6
        let id = last + step
        if (!step) {
          const l = v.getUint8(i++)
          id = l < 128 ? l : (l & 127) | (v.getUint8(i++) << 7)
        }
        if (id <= last || id > 768) throw Error('玩家编号错误')
        flags = id | ((h & 63) << 10)
        last = id
      } else {
        flags = v.getUint16(i, true)
        i += 2
      }
      const id = flags & 1023
      if (!id || id > 768 || seen.has(id) || (full && flags >>> 12)) throw Error('玩家编号错误')
      seen.add(id)
      if (seen.size > 100) throw Error('位置帧过长')
      const prev = full ? undefined : this.baseline.get(id)
      const state = prev ? [...prev] : [0, 0, 0, 0]
      for (let j = 0; j < 4; j++) {
        if (!full) {
          if (!(flags & (1 << (12 + j)))) {
            if (!prev) throw Error('缺少位置基准')
            continue
          }
          if (j !== 3) {
            const delta = v.getInt8(i++)
            if (delta !== -128) {
              if (!prev) throw Error('缺少位置基准')
              state[j] += delta
              continue
            }
          }
        }
        if (meadow && j < 2) {
          state[j] = Number(v.getBigInt64(i, true))
          i += 8
        } else {
          state[j] = v.getInt16(i, true)
          i += 2
        }
      }
      const [x, z, y, yaw] = state
      if (
        (meadow
          ? Math.max(Math.abs(x), Math.abs(z)) > fieldLimit * 100
          : Math.abs(x) > 14000 || z < -9000 || z > 32500) ||
        Math.abs(y) > 4000 ||
        yaw === -32768
      )
        throw Error('位置超出范围')
      next.set(id, state)
      positions.push({
        id,
        pose: {
          x: x / 100,
          y: y / 100,
          z: z / 100,
          yaw: (yaw * Math.PI) / 32767,
          crouching: !!(flags & 1024),
          grounded: !!(flags & 2048),
        },
      })
    }
    this.baseline = next
    return {
      type: 'positions',
      at,
      full,
      meadow,
      positions,
    }
  }
}
