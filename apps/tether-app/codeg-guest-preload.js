const { contextBridge, ipcRenderer } = require('electron')

if (process.isMainFrame === true) {
  contextBridge.exposeInMainWorld('__tetherBrowserSurface', {
    show(payload) {
      ipcRenderer.sendToHost('tether:browser-surface', payload)
    },
    openExternal(url) {
      if (navigator.userActivation.isActive) ipcRenderer.sendToHost('tether:browser-open-external', url)
    },
    hide(id) {
      ipcRenderer.sendToHost('tether:browser-surface', { id })
    }
  })
  contextBridge.exposeInMainWorld('__tetherAntigravityBrowser', {
    open({ authorization, redirectUri }) {
      return ipcRenderer.invoke('tether:antigravity-browser-open', { authorization, redirectUri })
    }
  })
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
  contextBridge.exposeInMainWorld('__tetherNodeCliBridge', {
    send(payload) {
      ipcRenderer.sendToHost('tether:node-cli-catalog', payload)
    },
    onReply(listener) {
      const receive = (_event, payload) => listener(payload)
      ipcRenderer.on('tether:node-cli-catalog-reply', receive)
      return () => ipcRenderer.removeListener('tether:node-cli-catalog-reply', receive)
    }
  })
  contextBridge.exposeInMainWorld('__tetherGeminiAccountBridge', {
    send(payload) {
      ipcRenderer.sendToHost('tether:gemini-account-save', payload)
    },
    onReply(listener) {
      const receive = (_event, payload) => listener(payload)
      ipcRenderer.on('tether:gemini-account-save-reply', receive)
      return () => ipcRenderer.removeListener('tether:gemini-account-save-reply', receive)
    }
  })
}
