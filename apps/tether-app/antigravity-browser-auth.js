'use strict'

function googleAuthorizationUrl({ authorization, redirectUri } = {}) {
  if (typeof authorization !== 'string' || authorization.length > 8192
      || typeof redirectUri !== 'string' || redirectUri.length > 200) return null
  try {
    const url = new URL(authorization)
    const redirect = new URL(redirectUri)
    if (url.origin !== 'https://accounts.google.com'
        || !['/o/oauth2/v2/auth', '/o/oauth2/auth'].includes(url.pathname)
        || url.username || url.password || url.hash
        || redirect.protocol !== 'http:' || redirect.hostname !== '127.0.0.1'
        || !redirect.port || redirect.username || redirect.password || redirect.hash || redirect.search
        || redirect.pathname !== '/'
        || url.searchParams.getAll('redirect_uri').length !== 1
        || url.searchParams.get('redirect_uri') !== redirect.href
        || url.searchParams.getAll('state').length !== 1 || !url.searchParams.get('state')
        || url.searchParams.getAll('response_type').length !== 1 || url.searchParams.get('response_type') !== 'code'
        || url.searchParams.getAll('client_id').length !== 1
        || !url.searchParams.get('client_id')?.endsWith('.apps.googleusercontent.com')) return null
    return url.href
  } catch (_) { return null }
}

function registerAntigravityBrowserAuth({ ipcMain, getNativeWorkbench, confirmAuthorization, openExternal }) {
  const pending = new WeakSet()
  ipcMain.handle('tether:antigravity-browser-open', async (event, request) => {
    const sender = event.sender
    if (pending.has(sender)) return false
    try {
      if (!event.senderFrame || event.senderFrame !== sender.mainFrame
          || !sender.isFocused()
          || !['http:', 'https:'].includes(new URL(event.senderFrame.url).protocol)) return false
      const scope = getNativeWorkbench()?.allowCodegBrowserAuth(sender)
      if (!scope) return false
      const url = googleAuthorizationUrl(request ?? {})
      if (!url) return false
      pending.add(sender)
      if (!await confirmAuthorization(sender, scope.targetId)) return false
      if (event.senderFrame !== sender.mainFrame || getNativeWorkbench()?.allowCodegBrowserAuth(sender) !== scope) {
        return false
      }
      await openExternal(url)
      return true
    } catch (_) { return false } finally { pending.delete(sender) }
  })
}

module.exports = { googleAuthorizationUrl, registerAntigravityBrowserAuth }
