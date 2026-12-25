// Node test codec for the checked-in protocol fixtures. No browser or game engine required.
import { encode, decode } from '@msgpack/msgpack'
const table = Uint32Array.from(
  {
    length: 256,
  },
  (_, i) => {
    let crc = i
    for (let b = 0; b < 8; b++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    return crc
  }
)
export function crc32(data) {
  let crc = -1
  for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ table[(crc ^ data[i]) & 255]
  return (crc ^ -1) >>> 0
}
export const view = (data) => new DataView(data.buffer, data.byteOffset, data.byteLength)
export function seal(data) {
  view(data).setUint32(data.length - 4, crc32(data.subarray(0, -4)), true)
  return data
}
export function checked(data, limit) {
  if (data.length < 5 || data.length > limit) throw Error('消息长度错误')
  const body = data.subarray(0, -4)
  if (crc32(body) !== view(data).getUint32(body.length, true)) throw Error('消息校验失败')
  return body
}
export const media = 'application/octet-stream'
export function apiFrame(value) {
  const body = encode(value, {
    ignoreUndefined: true,
    maxDepth: 14,
  })
  if (body.length + 5 > 2048) throw Error('请求过长')
  const bytes = new Uint8Array(body.length + 5)
  bytes[0] = 0x60
  bytes.set(body, 1)
  return seal(bytes)
}
export async function apiValue(response) {
  if (response.headers.get('Content-Type') !== media || Number(response.headers.get('Content-Length')) > 4096)
    throw Error('服务器响应格式错误')
  const body = checked(new Uint8Array(await response.arrayBuffer()), 4096)
  if (body[0] !== 0x60) throw Error('服务器响应格式错误')
  const value = decode(body.subarray(1), {
    maxStrLength: 2048,
    maxMapLength: 8,
    maxArrayLength: 0,
    maxBinLength: 0,
    maxExtLength: 0,
  })
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('服务器响应格式错误')
  return value
}
