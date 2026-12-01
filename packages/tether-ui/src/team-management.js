import { createUiControls } from './ui-controls.js'
import { createUiOverlays } from './ui-overlays.js'

export function createTeamManagementPage(React) {
  const h = React.createElement
  const { StyledSelect, StyledCheckbox, SegmentedControl } = createUiControls(React)
  const { ConfirmDialog, useConfirmDialog } = createUiOverlays(React)
  const PERMISSIONS = [
    ['files.read', '文件读取'],
    ['files.write', '文件写入'],
    ['agent.use', 'Agent 使用'],
    ['terminal.use', '终端使用'],
      ['remote_desktop.use', '远程桌面'],
    ['workbench:dsh', 'DSH 工作区'],
    ['workbench:codeg', 'Codeg 工作区'],
    ['workbench:herdr', 'Herdr 终端'],
    ['workbench:files', '工作区文件']
  ]
  const roleName = (role) => ({ owner: '所有者', admin: '管理员', member: '成员' }[role] || role || '成员')
  const errorText = (error) => String((error && error.message) || error || '请求失败')

  function TeamManagementPage({ api, post, devices = [], userId = '', onStateChanged }) {
    const [teams, setTeams] = React.useState([])
    const [teamId, setTeamId] = React.useState('')
    const [members, setMembers] = React.useState([])
    const [shares, setShares] = React.useState([])
    const [busy, setBusy] = React.useState(false)
    const [error, setError] = React.useState('')
    const [teamName, setTeamName] = React.useState('')
    const [inviteEmail, setInviteEmail] = React.useState('')
    const [inviteRole, setInviteRole] = React.useState('member')
    const [inviteToken, setInviteToken] = React.useState('')
    const [issuedToken, setIssuedToken] = React.useState('')
    const [deviceId, setDeviceId] = React.useState('')
    const [permissions, setPermissions] = React.useState(['files.read'])
    const [allowedRoots, setAllowedRoots] = React.useState('')
    const requestEpoch = React.useRef(0)
    const { confirmAction, confirmDialogProps } = useConfirmDialog()
    const selectedTeam = teams.find((team) => team.team_id === teamId) || null
    const ownDevices = devices.filter((device) => device && device.device_id && device.owner_id === userId)
    const ownerDeviceById = new Map(ownDevices.map((device) => [device.device_id, device]))
    const manager = !!selectedTeam && ['owner', 'admin'].includes(selectedTeam.role)
    const selectedShare = shares.find((share) => share.device_id === deviceId) || null
    const style = {
      field: { height: 32, minWidth: 0, boxSizing: 'border-box', border: '1px solid var(--dsw-alias-border-l2, #e4e7ec)', borderRadius: 6, padding: '0 9px', background: 'var(--dsw-alias-bg-base, #fff)', color: 'var(--dsw-alias-label-primary, #101828)', fontSize: 12 },
      button: { height: 30, padding: '0 10px', border: 0, borderRadius: 6, background: 'var(--dsw-alias-interactive-bg-hover, #f2f4f7)', color: 'var(--dsw-alias-label-secondary, #344054)', fontSize: 12, cursor: 'pointer' },
      primary: { height: 30, padding: '0 11px', border: 0, borderRadius: 6, background: 'var(--dsw-alias-button-primary-fill, #101828)', color: 'var(--dsw-alias-label-primary-inverted, #fff)', fontSize: 12, cursor: 'pointer' },
      card: { padding: 12, border: '1px solid var(--dsw-alias-border-l1, #eaecf0)', borderRadius: 10, background: 'var(--dsw-alias-bg-layer-1, #fff)' },
      muted: { color: 'var(--dsw-alias-label-tertiary, #667085)', fontSize: 11.5, lineHeight: 1.55 }
    }

    const readJson = async (path) => api(path)
    const send = async (path, method, body) => api(path, {
      method,
      ...(method === 'GET' ? {} : { body: JSON.stringify(body || {}) })
    })
    const refresh = async (preferredTeam = teamId) => {
      const epoch = ++requestEpoch.current
      setBusy(true); setError('')
      try {
        const result = await readJson('/api/teams')
        if (epoch !== requestEpoch.current) return
        const rows = Array.isArray(result && result.teams) ? result.teams : []
        setTeams(rows)
        const nextId = rows.some((item) => item.team_id === preferredTeam) ? preferredTeam : (rows[0] && rows[0].team_id) || ''
        setTeamId(nextId)
        if (nextId) {
          const [memberResult, shareResult] = await Promise.all([
            readJson('/api/teams/' + encodeURIComponent(nextId) + '/members'),
            readJson('/api/teams/' + encodeURIComponent(nextId) + '/shares')
          ])
          if (epoch !== requestEpoch.current) return
          setMembers(Array.isArray(memberResult && memberResult.members) ? memberResult.members : [])
          setShares(Array.isArray(shareResult && shareResult.shares) ? shareResult.shares : [])
        } else { setMembers([]); setShares([]) }
      } catch (requestError) {
        if (epoch === requestEpoch.current) setError(errorText(requestError))
      } finally {
        if (epoch === requestEpoch.current) setBusy(false)
      }
    }

    React.useEffect(() => { void refresh('') }, [])
    React.useEffect(() => {
      setPermissions(selectedShare ? (selectedShare.permissions || []) : ['files.read'])
      setAllowedRoots(selectedShare ? (selectedShare.allowed_roots || []).join('\n') : '')
    }, [deviceId, teamId, selectedShare])

    const act = async (operation) => {
      setBusy(true); setError('')
      try { await operation() } catch (requestError) { setError(errorText(requestError)) }
      finally { setBusy(false) }
    }
    const createTeam = (event) => {
      event.preventDefault()
      const name = teamName.trim()
      if (!name) { setError('请输入团队名称。'); return }
      void act(async () => {
        const result = await send('/api/teams', 'POST', { name })
        setTeamName('')
        const createdId = result && result.team && result.team.team_id
        await refresh(createdId || '')
      })
    }
    const issueInvite = (event) => {
      event.preventDefault()
      if (!teamId || !manager) return
      void act(async () => {
        const result = await send('/api/teams/' + encodeURIComponent(teamId) + '/invites', 'POST', {
          email: inviteEmail.trim() || undefined, role: inviteRole
        })
        setIssuedToken(String(result && result.token || ''))
        setInviteEmail('')
      })
    }
    const acceptInvite = (event) => {
      event.preventDefault()
      if (!inviteToken.trim()) { setError('请输入邀请令牌。'); return }
      void act(async () => {
        const result = await send('/api/teams/invites/accept', 'POST', { token: inviteToken.trim() })
        setInviteToken(''); setIssuedToken('')
        await refresh(result && result.team_id || '')
        if (onStateChanged) await onStateChanged()
      })
    }
    const removeMember = async (member) => {
      if (!teamId || !member || member.role === 'owner') return
      const leaving = member.user_id === userId
      if (!(await confirmAction({
        title: leaving ? '退出此团队' : '移除团队成员',
        message: leaving
          ? '确定退出此团队？当前共享设备权限会随成员关系撤销。'
          : '确定移除此团队成员？其共享设备权限会随成员关系撤销。',
        confirmLabel: leaving ? '退出团队' : '移除',
        danger: true
      }))) return
      void act(async () => {
        await send('/api/teams/' + encodeURIComponent(teamId) + '/members/' + encodeURIComponent(member.user_id), 'DELETE')
        if (member.user_id === userId) await refresh('')
        else await refresh(teamId)
        if (onStateChanged) await onStateChanged()
      })
    }
    const togglePermission = (permission) => {
      setPermissions((current) => current.includes(permission)
        ? current.filter((item) => item !== permission) : [...current, permission])
    }
    const saveShare = (event) => {
      event.preventDefault()
      if (!teamId || !deviceId || !permissions.length) { setError('请选择设备和至少一项共享能力。'); return }
      const roots = allowedRoots.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)
      if (permissions.some((item) => item === 'files.read' || item === 'files.write') && !roots.length) {
        setError('文件读取或写入需要至少指定一个目标设备绝对路径。')
        return
      }
      void act(async () => {
        await send('/api/teams/' + encodeURIComponent(teamId) + '/shares', 'POST', {
          device_id: deviceId, permissions, allowed_roots: roots
        })
        await refresh(teamId)
        if (onStateChanged) await onStateChanged()
      })
    }
    const revokeShare = async (share) => {
      if (!(await confirmAction({
        title: '撤销设备分享',
        message: '确定撤销此设备分享？队友将失去对应的访问权限。',
        confirmLabel: '撤销分享',
        danger: true
      }))) return
      void act(async () => {
        await send('/api/teams/' + encodeURIComponent(teamId) + '/shares/' + encodeURIComponent(share.device_id), 'DELETE')
        await refresh(teamId)
        if (onStateChanged) await onStateChanged()
      })
    }
    const copyToken = async () => {
      try { await navigator.clipboard.writeText(issuedToken) } catch (_) { setError('无法访问剪贴板，请手动复制邀请令牌。') }
    }
    const permissionLabel = (permission) => (PERMISSIONS.find((entry) => entry[0] === permission) || [permission, permission])[1]
    const teamOptions = teams.map((team) => ({
      value: team.team_id,
      label: (team.name || team.team_id) + ' · ' + roleName(team.role)
    }))
    const sectionTitle = (title, detail) => h('div', { style: { display: 'grid', gap: 3, marginBottom: 9 } },
      h('strong', { style: { color: 'var(--dsw-alias-label-primary, #344054)', fontSize: 12.5 } }, title), detail ? h('span', { style: style.muted }, detail) : null)
    const memberRows = members.map((member) => h('div', { key: member.user_id, style: { display: 'flex', alignItems: 'center', gap: 8, minHeight: 34, borderTop: '1px solid var(--dsw-alias-border-l1, #f2f4f7)' } },
      h('span', { style: { flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'var(--dsw-alias-label-primary, #344054)', fontSize: 12 } },
        member.display_name || member.email || member.user_id, member.user_id === userId ? ' · 你' : ''),
      h('span', { style: { color: 'var(--dsw-alias-label-tertiary, #667085)', fontSize: 11 } }, roleName(member.role)),
      (manager || member.user_id === userId) && member.role !== 'owner' ? h('button', { type: 'button', disabled: busy, onClick: () => { void removeMember(member) }, style: style.button },
        member.user_id === userId ? '退出团队' : '移除') : null))
    const shareRows = shares.map((share) => {
      const device = devices.find((item) => item.device_id === share.device_id)
      const mayRevoke = manager || (device && device.owner_id === userId)
      return h('div', { key: share.device_id, style: { ...style.card, display: 'grid', gap: 7 } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
          h('span', { style: { flex: '1 1 auto', color: 'var(--dsw-alias-label-primary, #344054)', fontSize: 12, fontWeight: 600 } }, device && (device.name || device.device_id) || share.device_id),
          mayRevoke ? h('button', { type: 'button', disabled: busy, onClick: () => { void revokeShare(share) }, style: { ...style.button, color: 'var(--dsw-alias-state-error-primary, #b42318)' } }, '撤销分享') : null),
        h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: 5 } }, (share.permissions || []).map((permission) => h('span', {
          key: permission, style: { padding: '2px 6px', borderRadius: 5, background: 'var(--dsw-alias-interactive-bg-hover, #f2f4f7)', color: 'var(--dsw-alias-label-secondary, #475467)', fontSize: 10.5 }
        }, permissionLabel(permission)))),
        (share.allowed_roots || []).length ? h('div', { style: { ...style.muted, overflowWrap: 'anywhere' } }, '文件范围：' + share.allowed_roots.join(' · ')) : null)
    })

    return h('div', { style: { display: 'grid', gap: 14, maxWidth: 620 } },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 8 } },
        h(StyledSelect, {
          value: teamId,
          options: teamOptions,
          placeholder: '还没有团队',
          ariaLabel: '选择团队',
          disabled: busy || !teams.length,
          style: { flex: '1 1 auto' },
          onChange: (next) => { setTeamId(next); setError(''); setIssuedToken(''); void refresh(next) }
        }),
        h('button', {
          type: 'button', disabled: busy, onClick: () => { void refresh(teamId) },
          title: '刷新', 'aria-label': '刷新', className: 'tether-hover',
          style: { width: 30, height: 30, flex: '0 0 auto', display: 'grid', placeItems: 'center', border: 0, borderRadius: 6, background: 'var(--dsw-alias-interactive-bg-hover, #f2f4f7)', color: 'var(--dsw-alias-label-secondary, #344054)', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }
        }, h('span', { className: busy ? 'tether-spin' : '', style: { display: 'grid', placeItems: 'center' } },
          h('svg', { width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
            h('path', { d: 'M13.2 7.4A5.2 5.2 0 1 0 11.7 12' }),
            h('path', { d: 'M13.4 3.4v3.9H9.5' }))))),
      error ? h('div', { role: 'alert', style: { padding: '8px 10px', borderRadius: 6, background: 'rgba(180,35,24,.10)', color: 'var(--dsw-alias-state-error-primary, #b42318)', fontSize: 11.5, overflowWrap: 'anywhere' } }, error) : null,
      h('div', { style: style.card },
        sectionTitle('创建团队'),
        h('form', { onSubmit: createTeam, style: { display: 'flex', gap: 8 } },
          h('input', { type: 'text', maxLength: 80, value: teamName, onChange: (event) => setTeamName(event.target.value), placeholder: '团队名称', disabled: busy, style: { ...style.field, flex: '1 1 auto' } }),
          h('button', { type: 'submit', disabled: busy || !teamName.trim(), style: style.primary }, '创建'))),
      h('div', { style: style.card },
        sectionTitle('加入团队'),
        h('form', { onSubmit: acceptInvite, style: { display: 'flex', gap: 8 } },
          h('input', { type: 'text', value: inviteToken, onChange: (event) => setInviteToken(event.target.value), placeholder: '邀请令牌', disabled: busy, style: { ...style.field, flex: '1 1 auto' } }),
          h('button', { type: 'submit', disabled: busy || !inviteToken.trim(), style: style.button }, '加入'))),
      selectedTeam ? h(React.Fragment, null,
        h('div', { style: style.card },
          sectionTitle('成员', selectedTeam.name + ' · ' + roleName(selectedTeam.role)),
          memberRows.length ? memberRows : h('div', { style: style.muted }, '暂无成员')),
        manager ? h('div', { style: style.card },
          sectionTitle('邀请成员', '7 天有效'),
          h('form', { onSubmit: issueInvite, style: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 } },
            h('input', { type: 'email', value: inviteEmail, onChange: (event) => setInviteEmail(event.target.value), placeholder: '邮箱（可选）', disabled: busy, style: { ...style.field, flex: '1 1 180px' } }),
            h(SegmentedControl, {
              value: inviteRole,
              ariaLabel: '邀请角色',
              disabled: busy,
              options: selectedTeam.role === 'owner'
                ? [{ value: 'member', label: '成员' }, { value: 'admin', label: '管理员' }]
                : [{ value: 'member', label: '成员' }],
              onChange: (next) => setInviteRole(next)
            }),
            h('button', { type: 'submit', disabled: busy, style: style.button }, '生成邀请')),
          issuedToken ? h('div', { style: { display: 'grid', gap: 6, marginTop: 10 } },
            h('span', { style: style.muted }, '仅本次显示'),
            h('div', { style: { display: 'flex', gap: 6 } },
              h('input', { readOnly: true, value: issuedToken, style: { ...style.field, flex: '1 1 auto' } }),
              h('button', { type: 'button', onClick: copyToken, style: style.button }, '复制'))) : null) : null,
        h('div', { style: { ...style.card, display: 'grid', gap: 10 } },
          sectionTitle('设备共享'),
          h('form', { onSubmit: saveShare, style: { display: 'grid', gap: 10 } },
            h(StyledSelect, {
              value: deviceId,
              ariaLabel: '选择共享设备',
              placeholder: ownDevices.length ? '选择自己的设备' : '暂无自有设备',
              disabled: busy || !ownDevices.length,
              options: ownDevices.map((device) => ({
                value: device.device_id,
                label: (device.name || device.device_id) + (device.online ? ' · 在线' : ' · 离线')
              })),
              onChange: (next) => setDeviceId(next)
            }),
            h('div', { style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px,1fr))', gap: 4 } },
              PERMISSIONS.map(([permission, label, enabled = true]) => h(StyledCheckbox, {
                key: permission,
                label,
                title: enabled ? '' : '远控授权接口尚未接入',
                checked: permissions.includes(permission),
                disabled: busy || !enabled,
                onChange: () => togglePermission(permission)
              }))),
            permissions.some((item) => item === 'files.read' || item === 'files.write') ? h('label', { style: { display: 'grid', gap: 5, color: 'var(--dsw-alias-label-secondary, #475467)', fontSize: 11.5 } },
              '允许目录（每行一个绝对路径）',
              h('textarea', { rows: 3, value: allowedRoots, onChange: (event) => setAllowedRoots(event.target.value), disabled: busy,
                placeholder: 'D:/Shared', style: { boxSizing: 'border-box', width: '100%', resize: 'vertical', border: '1px solid var(--dsw-alias-border-l2, #e4e7ec)', borderRadius: 6, padding: 8, background: 'var(--dsw-alias-bg-base, #fff)', color: 'var(--dsw-alias-label-primary, #344054)', fontSize: 11.5 } })) : null,
            h('button', { type: 'submit', disabled: busy || !teamId || !deviceId || !permissions.length, style: style.primary }, selectedShare ? '保存共享' : '共享设备'))),
        h('div', { style: style.card },
          sectionTitle('已共享设备'),
          shareRows.length ? h('div', { style: { display: 'grid', gap: 8 } }, shareRows) : h('div', { style: style.muted }, '暂无'))
      ) : null,
      !teams.length ? h('div', { style: style.muted }, '暂无团队') : null,
      h(ConfirmDialog, confirmDialogProps)
    )
  }

  return TeamManagementPage
}
