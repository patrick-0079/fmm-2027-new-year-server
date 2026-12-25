// Node test codec for the checked-in protocol fixtures. No browser or game engine required.
export const teamSizes = [2, 3, 4, 5]
export const formats = [1, 3, 5, 7, 0]
export const formatNames = {
  1: '单局制',
  3: '先赢 2 局',
  5: '先赢 3 局',
  7: '先赢 4 局',
  0: '无尽模式',
}
export function roundProgress(mode, round, wins, opponent) {
  const turn = '第 ' + round + ' 局 · '
  if (mode === 'free') return turn + '我已赢 ' + wins + ' 局'
  const left = mode === 'duel' ? '我' : '我方'
  const right = mode === 'practice' ? '雪人' : '对方'
  return turn + left + ' ' + wins + ' 胜 / ' + right + ' ' + opponent + ' 胜'
}
export function cancelled(result) {
  return result.reason === 'load' || (result.reason === 'leave' && !result.winners.length)
}
export function matchTotals(result, id, last) {
  const line = result.lines?.find(([pid]) => pid === id)
  const hits = line ? '全场命中 ' + line[2][3] : '末局命中 ' + (last?.hits ?? 0)
  return (
    '累计胜局 ' +
    (line?.[1] ?? last?.wins ?? 0) +
    ' · ' +
    hits +
    ' 次 · 总用时 ' +
    Math.ceil(result.elapsed / 1000) +
    ' 秒'
  )
}
export function readIce(v) {
  const key = v.getUint32(1, true),
    at = Number(v.getBigUint64(5, true)),
    left = v.getUint32(13, true)
  const flag = v.getUint8(17),
    phase = flag & 127,
    red = v.getUint8(18),
    blue = v.getUint8(19)
  const n = v.getUint8(20),
    b = v.getUint8(21),
    hits = v.getUint8(22)
  if (
    !key ||
    (flag !== phase && phase !== 6) ||
    phase > 6 ||
    n < 1 ||
    n > 10 ||
    v.byteLength !== 25 + 26 * n + 16 * b + 13 * hits
  )
    throw Error('雪场快照长度异常')
  const round = v.getUint16(23, true)
  if (!round) throw Error('雪场局数异常')
  let offset = 25
  const byte = () => v.getUint8(offset++)
  function short() {
    offset += 2
    return v.getUint16(offset - 2, true)
  }
  function signed() {
    offset += 2
    return v.getInt16(offset - 2, true)
  }
  const point = () => ({
    x: signed() / 100,
    y: signed() / 100,
    z: signed() / 100,
  })
  const players = [],
    balls = [],
    impacts = []
  for (let i = 0; i < n; i++) {
    const id = short(),
      ack = short(),
      pos = point(),
      yaw = signed() / 10000,
      hp = byte(),
      ammo = byte(),
      flags = byte()
    const maxHp = flags & 32 ? 6 : 5
    if (hp > maxHp || ammo > 3 || flags > 127) throw Error('雪场角色状态异常')
    players.push({
      id,
      ack,
      ...pos,
      yaw,
      hp,
      ammo,
      crouched: !!(flags & 1),
      offline: !!(flags & 2),
      gone: !!(flags & 4),
      ready: !!(flags & 8),
      vote: !!(flags & 16),
      maxHp,
      won: !!(flags & 64),
      kos: byte(),
      lost: byte(),
      shield: 20 * byte(),
      respawn: 20 * byte(),
      refill: 20 * byte(),
      cooldown: 20 * byte(),
      hits: short(),
      vy: v.getInt8(offset++) / 12,
      wins: short(),
    })
  }
  for (let i = 0; i < b; i++)
    balls.push({
      id: short(),
      owner: short(),
      ...point(),
      v: point(),
    })
  for (let i = 0; i < hits; i++)
    impacts.push({
      id: short(),
      owner: short(),
      target: short(),
      ...point(),
      kind: byte(),
    })
  return {
    type: 'snow',
    op: 'frame',
    key,
    at,
    left,
    phase,
    roundReason: phase === 6 ? (flag & 128 ? 'time' : 'score') : undefined,
    round,
    red,
    blue,
    players,
    balls,
    impacts,
  }
}
