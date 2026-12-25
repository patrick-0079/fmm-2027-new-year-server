// Inside a disposable Podman container. Only publish the forwarded port
// on the host's loopback address, never on a public or LAN interface.
const assert = require('node:assert/strict')
const net = require('node:net')
assert(require('node:fs').existsSync('/run/.containerenv'))
net.createServer((client) => {
  const game = net.connect(18954, '127.0.0.1')
  const close = () => {
    client.destroy()
    game.destroy()
  }
  for (const peer of [game, client]) {
    peer.on('error', close)
    peer.on('close', close)
  }
  client.pipe(game).pipe(client)
}).listen(18955, '0.0.0.0')
