const basic = ['overview', 'events', 'history', 'subscribe']
const game = ['players', 'player', 'rooms', 'logs', 'audit', 'backups', 'check', 'versions', 'jobs']
const operate = [
  'protect',
  'backup',
  'recover',
  'kick',
  'room',
  'controls',
  'broadcast',
  'maintenance',
  'cancel',
]
const manageAccounts = ['account', 'ban', 'unban']
const manageHost = ['service', 'release', 'restore']

export const writes = new Set([...operate, ...manageAccounts, ...manageHost])
const roles = new Map([
  ['viewer', new Set(basic)],
  ['operator', new Set([...basic, ...game, ...operate])],
  ['accounts', new Set([...basic, 'accounts', 'audit', ...manageAccounts])],
  ['admin', new Set([...basic, ...game, 'accounts', 'backup.read', ...writes])],
])

// The remote service independently enforces its own role map before dispatch.
export const allow = (role, op) => !!roles.get(role)?.has(op)
