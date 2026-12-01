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
}
