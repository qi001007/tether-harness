const { contextBridge, ipcRenderer } = require('electron')

async function startAccountLogin(channel, ...args) {
  try { return await ipcRenderer.invoke(channel, ...args) }
  catch (error) {
    const message = String(error.message || '').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '')
    throw new Error(message || '未能发起登录，请检查目标节点后重试。')
  }
}

contextBridge.exposeInMainWorld('tetherApp', {
  info: () => ipcRenderer.invoke('tether:app-info'),
  services: () => ipcRenderer.invoke('tether:services'),
  onLocalNodeReady: (callback) => {
    const listener = (_event, device) => callback(device)
    ipcRenderer.on('tether:local-node-ready', listener)
    return () => ipcRenderer.off('tether:local-node-ready', listener)
  },
  probeServices: () => ipcRenderer.invoke('tether:probe-services'),
  startServices: () => ipcRenderer.invoke('tether:start-services'),
  stopServices: () => ipcRenderer.invoke('tether:stop-services'),
  restartServices: () => ipcRenderer.invoke('tether:restart-services'),
  recoverLocalNode: (device, mode) => ipcRenderer.invoke('tether:recover-local-node', device, mode),
  updatesStatus: () => ipcRenderer.invoke('tether:updates-status'),
  updatesCheck: () => ipcRenderer.invoke('tether:updates-check'),
  updatesPrepare: () => ipcRenderer.invoke('tether:updates-prepare'),
  updatesApply: (preparedId) => ipcRenderer.invoke('tether:updates-apply', preparedId),
  autoStartAtLogin: () => ipcRenderer.invoke('tether:autostart-get'),
  setAutoStartAtLogin: (enabled) => ipcRenderer.invoke('tether:autostart-set', enabled),
  enrollDevice: (userToken) => ipcRenderer.invoke('tether:enroll-device', userToken),
  resetSurfaceAuth: (origin) => ipcRenderer.invoke('tether:reset-surface-auth', origin),
  inspectSurfaceLogin: (request) => ipcRenderer.invoke('tether:inspect-surface-login', request),
  workbenchLogin: () => ipcRenderer.invoke('tether:workbench-login'),
  workbenchAuthStatus: () => ipcRenderer.invoke('tether:workbench-auth-status'),
  workbenchBindLegacy: (credentials) => ipcRenderer.invoke('tether:workbench-bind-legacy', credentials),
  workbenchRegisterAccount: () => ipcRenderer.invoke('tether:workbench-register-account'),
  workbenchEnrollLocalDevice: () => ipcRenderer.invoke('tether:workbench-enroll-local-device'),
  workbenchLogout: () => ipcRenderer.invoke('tether:workbench-logout'),
  hubRequest: (request) => ipcRenderer.invoke('tether:hub-request', request),
  sftpRelay: (request) => ipcRenderer.invoke('tether:sftp-relay', request),
  subscribeHubEvents: () => ipcRenderer.invoke('tether:hub-events-subscribe'),
  unsubscribeHubEvents: () => ipcRenderer.invoke('tether:hub-events-unsubscribe'),
  workbenchCatalog: (targetId) => ipcRenderer.invoke('tether:workbench-catalog', targetId),
  workbenchOpen: (targetId, serviceId) => ipcRenderer.invoke('tether:workbench-open', targetId, serviceId),
  workbenchOpenCodegSettings: (targetId) => ipcRenderer.invoke('tether:workbench-open-codeg-settings', targetId),
  startQoderAccountLogin: (targetId, requestId) => startAccountLogin('tether:qoder-account-login-start', targetId, requestId),
  cancelQoderAccountLogin: (targetId, requestId) => ipcRenderer.invoke('tether:qoder-account-login-cancel', targetId, requestId),
  startCodexAccountLogin: (targetId, profile, mode, requestId) => startAccountLogin('tether:codex-account-login-start', targetId, profile, mode, requestId),
  cancelCodexAccountLogin: (targetId, requestId) => ipcRenderer.invoke('tether:codex-account-login-cancel', targetId, requestId),
  startDshAccountLogin: (targetId, grantId, instance) => ipcRenderer.invoke('tether:dsh-account-login-start', targetId, grantId, instance),
  cancelDshAccountLogin: (grantId) => ipcRenderer.invoke('tether:dsh-account-login-cancel', grantId),
  workbenchAccountStatus: (targetId, instance, grantId) => ipcRenderer.invoke('tether:workbench-account-status', targetId, instance, grantId),
  workbenchOpenLegacyCodeg: (targetId) => ipcRenderer.invoke('tether:workbench-open-legacy-codeg', targetId),
  workbenchOpenDshSurface: (targetId) => ipcRenderer.invoke('tether:workbench-open-dsh-surface', targetId),
  workbenchClose: (targetId, serviceId, grantId) => ipcRenderer.invoke('tether:workbench-close', targetId, serviceId, grantId),
  workbenchView: (targetId, serviceId, visible) => ipcRenderer.invoke('tether:workbench-view', targetId, serviceId, visible),
  filesRequest: (request) => ipcRenderer.invoke('tether:files-request', request),
  openLogs: () => ipcRenderer.invoke('tether:open-logs'),
  openDataDir: () => ipcRenderer.invoke('tether:open-data'),
  openExternal: (url) => ipcRenderer.invoke('tether:open-external', url),
  openInstalledApps: () => ipcRenderer.invoke('tether:open-installed-apps'),
  openPanelWindow: (options) => {
    let theme = 'system'
    try { theme = window.localStorage.getItem('tether.theme') || 'system' } catch (_) {}
    const darkTheme = theme === 'dark' || (theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches)
    return ipcRenderer.invoke('tether:panel-window-open', { ...options, darkTheme })
  },
  closePanelWindow: (kind) => ipcRenderer.invoke('tether:panel-window-close', kind),
  onPanelWindowUpdate: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:panel-window-update', listener)
    return () => ipcRenderer.off('tether:panel-window-update', listener)
  },
  windowControl: (action) => ipcRenderer.invoke('tether:window-control', action),
  onWindowState: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:window-state', listener)
    return () => ipcRenderer.off('tether:window-state', listener)
  },
  onWorkbenchLoginResult: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:workbench-login-result', listener)
    return () => ipcRenderer.off('tether:workbench-login-result', listener)
  },
  onHubEvent: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:hub-event', listener)
    return () => ipcRenderer.off('tether:hub-event', listener)
  },
  onStatus: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:status', listener)
    return () => ipcRenderer.off('tether:status', listener)
  },
  onSurfaceBootFailed: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:surface-boot-failed', listener)
    return () => ipcRenderer.off('tether:surface-boot-failed', listener)
  },
  onSurfaceStyleBroken: (callback) => {
    const listener = (_event, value) => callback(value)
    ipcRenderer.on('tether:surface-style-broken', listener)
    return () => ipcRenderer.off('tether:surface-style-broken', listener)
  }
})
