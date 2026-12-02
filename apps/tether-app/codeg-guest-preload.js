const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame === true) {
  contextBridge.exposeInMainWorld('__tetherHerdrBridge', {
    send(payload) {
      ipcRenderer.sendToHost('tether:herdr-terminal', payload)
    },
    onReply(listener) {
      const receive = (_event, payload) => listener(payload)
      ipcRenderer.on('tether:herdr-terminal-reply', receive)
      return () => ipcRenderer.removeListener('tether:herdr-terminal-reply', receive)
    }
  })
  // Native DeepSeek conversation RPC. The host relays a bounded command to the
  // node with its own credentials; the guest never sees a token. Prompt text
  // travels in this IPC payload, never in a URL/hash.
  contextBridge.exposeInMainWorld('__tetherNativeDshBridge', {
    send(payload) {
      ipcRenderer.sendToHost('tether:native-dsh', payload)
    },
    onReply(listener) {
      const receive = (_event, payload) => listener(payload)
      ipcRenderer.on('tether:native-dsh-reply', receive)
      return () => ipcRenderer.removeListener('tether:native-dsh-reply', receive)
    }
  })
}
