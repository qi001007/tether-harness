// Scope supplementary instructions and tools to the selected ACP session.
const fs = require('node:fs')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { Transform } = require('node:stream')
const { StringDecoder } = require('node:string_decoder')

const caller = process.env.CODEG_CLI_CALLER || ''
const entry = (process.argv[1] || '').replaceAll('\\', '/')
const agent = entry.endsWith('/deepseek-acp/lib/bin.js') ? 'deepseek'
  : entry.endsWith('/codex-acp/dist/index.js') ? 'codex' : ''

function consume(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'))
    fs.unlinkSync(file)
    return data
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

if (agent && /^[0-9a-f-]{36}$/i.test(caller) && process.env.CODEG_DATA_DIR) {
  const store = path.join(process.env.CODEG_DATA_DIR, 'work-modes')
  const binding = path.join(store, caller + '.json')
  const bindingPending = () => fs.existsSync(store) && fs.readdirSync(store).some(name => {
    if (name !== 'connecting' && !name.startsWith('reviewer-connecting-')) return false
    const marker = fs.statSync(path.join(store, name), { throwIfNoEntry: false })
    return marker && Date.now() - marker.mtimeMs < 35000
  })

  // CodeG can finish session/load before returning the new connection ID.
  // A resume scope is staged by the original session ID; a fresh session
  // consumes a caller-specific scope as soon as that connection is published.
  function readScope(frame) {
    const session = frame.params.sessionId
    if (typeof session === 'string' && session) {
      const digest = createHash('sha256').update(session).digest('hex')
      const resumed = consume(path.join(store, 'resume-' + agent + '-' + digest + '.json'))
      if (resumed) return resumed
    }
    const deadline = Date.now() + 1500
    while (!fs.existsSync(binding) && bindingPending() && Date.now() < deadline)
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10)
    return consume(binding)
  }

  function applyScope(frame, bound) {
    const rule = typeof bound === 'string' ? bound : bound.instructions
    if (agent === 'deepseek') {
      globalThis[Symbol.for('tether.sessionInstructions')] = rule
    } else {
      const previous = frame.params.systemPrompt?.content || []
      frame.params.systemPrompt = { mode: 'append', content: [...previous, { type: 'text', text: rule }] }
    }
    if (bound.super) {
      const name = 'tether-super-work'
      frame.params.mcpServers = [...(frame.params.mcpServers || []).filter(server => server.name !== name), {
        name, command: process.execPath,
        args: [path.join(__dirname, 'super-work.cjs'), caller, JSON.stringify(bound.super)],
        env: [{ name: 'CODEG_DATA_DIR', value: process.env.CODEG_DATA_DIR }],
      }]
    }
  }

  const stdin = process.stdin
  let pending = ''
  const decoder = new StringDecoder('utf8')
  const input = new Transform({
    transform(chunk, encoding, done) {
      pending += decoder.write(chunk)
      let end
      while ((end = pending.indexOf('\n')) >= 0) {
        let line = pending.slice(0, end)
        pending = pending.slice(end + 1)
        if (/"session\/(?:new|load|resume)"/.test(line)) {
          const frame = JSON.parse(line)
          if (['session/new', 'session/load', 'session/resume'].includes(frame.method)) {
            const bound = readScope(frame)
            if (bound) {
              applyScope(frame, bound)
              line = JSON.stringify(frame)
            }
          }
        }
        this.push(line + '\n')
      }
      done()
    },
    flush(done) { this.push(pending + decoder.end()); done() },
  })
  Object.defineProperty(process, 'stdin', { configurable: true, value: input })
  stdin.pipe(input)
}
