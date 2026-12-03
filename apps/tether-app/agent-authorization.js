const { randomUUID } = require('node:crypto')
const { isIP } = require('node:net')

const providers = {
  codex: ['https://auth.openai.com/oauth/authorize', 'https://auth.openai.com/codex/device'],
  dsh: ['https://platform.deepseek.com/dsh/authorize'],
  qoder: ['https://qoder.cn/device/selectAccounts', 'https://qoder.com/device/selectAccounts'],
}

function authorizationNavigation(raw, callbackUrl, agentId) {
  let url
  try { url = new URL(raw) } catch { return false }
  if (url.username || url.password) return false
  if (callbackUrl) {
    const callback = new URL(callbackUrl)
    if (['localhost', '127.0.0.1'].includes(callback.hostname) && callback.protocol === 'http:'
        && callback.origin === url.origin && (url.pathname === callback.pathname
          || (agentId === 'codex' && url.pathname === '/success'))) return true
  }
  return url.protocol === 'https:' && !url.port && url.hostname.includes('.')
    && !isIP(url.hostname) && !url.hostname.endsWith('.localhost') && !url.hostname.endsWith('.local')
}

async function openAgentAuthorization({ BrowserWindow, session, dialog, shell, parent, dark, targetId, hubIssuer, proxySettings }, startUrl,
  { agentId, callbackUrl, onCancel }) {
  const start = new URL(startUrl)
  const allowed = agentId === 'tether' && hubIssuer
    ? start.protocol === 'https:' && start.origin === new URL(hubIssuer).origin
    : providers[agentId]?.includes(start.origin + start.pathname)
  if (!allowed || start.username || start.password || start.hash) {
    throw new Error('授权地址无效，请从账号页重新登录。')
  }
  const isolated = session.fromPartition('tether-agent-auth-' + randomUUID(), { cache: false })
  await isolated.setProxy(proxySettings || { mode: 'system' })
  isolated.setPermissionRequestHandler((_wc, _permission, answer) => answer(false))
  isolated.setPermissionCheckHandler(() => false)
  isolated.on('will-download', (event) => event.preventDefault())
  const window = new BrowserWindow({
    parent, width: 720, height: 780, show: false, autoHideMenuBar: true,
    backgroundColor: dark ? '#17191d' : '#fafafa',
    webPreferences: { session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
      webviewTag: false, webSecurity: true, devTools: false },
  })
  let completed = false
  let asking = false
  let inBrowser = false
  const title = (host) => agentId === 'tether' ? '登录 Tether · ' + host : 'Tether · ' + agentId.toUpperCase() + ' 登录 · ' + targetId + ' · ' + host
  window.setTitle(title(start.hostname))
  window.removeMenu()
  const contents = window.webContents
  const close = () => {
    completed = true
    if (!window.isDestroyed()) window.destroy()
  }
  window.once('closed', () => {
    void isolated.clearStorageData().catch(() => {})
    if (!completed) onCancel?.()
  })
  window.on('page-title-updated', (event) => event.preventDefault())
  window.once('ready-to-show', () => { if (!window.isDestroyed() && !inBrowser) window.show() })
  const askForLocalBrowser = async () => {
    if (asking || inBrowser || window.isDestroyed()) return
    asking = true
    try {
      const { response } = await dialog.showMessageBox(window, {
        type: 'question', title: '继续账号授权', message: '是否在这台电脑的系统浏览器继续授权？',
        detail: '完成后回到 Tether，账号会保存在选中的节点。',
        buttons: ['在这台电脑的浏览器继续', '取消登录'], defaultId: 0, cancelId: 1,
      })
      if (window.isDestroyed()) return
      if (response !== 0) { window.close(); return }
      await shell.openExternal(start.href)
      inBrowser = true
      if (!window.isDestroyed()) window.hide()
    } catch { if (!window.isDestroyed()) window.close() }
    finally { asking = false }
  }
  function allowNavigation(raw) {
    if (!authorizationNavigation(raw, callbackUrl, agentId)) return false
    if (new URL(raw).hostname === 'accounts.google.com') {
      void askForLocalBrowser()
      return false
    }
    return true
  }
  for (const eventName of ['will-navigate', 'will-redirect']) {
    contents.on(eventName, (event, url, _inPlace, mainFrame) => {
      if (mainFrame !== false && !allowNavigation(url)) event.preventDefault()
    })
  }
  contents.on('did-navigate', (_event, url) => {
    if (authorizationNavigation(url, callbackUrl, agentId)) window.setTitle(title(new URL(url).hostname))
  })
  contents.on('did-fail-load', (_event, errorCode, _description, _url, mainFrame) => {
    if (mainFrame && errorCode !== -3) void askForLocalBrowser()
  })
  contents.setWindowOpenHandler(({ url }) => {
    if (allowNavigation(url)) void contents.loadURL(url).catch(() => {})
    return { action: 'deny' }
  })
  void contents.loadURL(start.href).catch(() => {})
  return { close, show: () => { if (!window.isDestroyed()) window.show() } }
}

module.exports = { openAgentAuthorization, authorizationNavigation }
