import { useState, type FormEvent } from 'react'
import type { CloudAuthConfig, CloudAuthSession } from '../../services/cloudAuth'
import { authenticatedCloudFetch } from '../../services/cloudSession'
import type { NoticesConnection } from './PhaseNotices'

const requestKey = 'body-shop-private-password-recovery'
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function readPrivatePasswordRecovery() {
  const code = new URLSearchParams(location.search).get('code')
  if (!code || !uuid.test(code)) return null
  try {
    const saved = JSON.parse(localStorage.getItem(requestKey) ?? 'null')
    return uuid.test(saved?.requestId ?? '') && uuid.test(saved?.companyId ?? '')
      ? { requestId: String(saved.requestId), companyId: String(saved.companyId), code }
      : null
  } catch {
    return null
  }
}

async function recoveryRequest(
  config: CloudAuthConfig, session: CloudAuthSession, body: Record<string, string>,
) {
  const result = await authenticatedCloudFetch(config.url + '/functions/v1/private-password-recovery', {
    method: 'POST',
    headers: { apikey: config.anonKey, Authorization: 'Bearer ' + session.accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  }, session, config)
  const payload = await result.json().catch(() => null)
  if (!result.ok || !payload) throw new Error(payload?.message || 'Recupero temporaneamente non disponibile.')
  return payload as { requestId?: string; ok?: boolean }
}

export function PrivatePasswordRecoveryButton({ connection }: { connection: NoticesConnection }) {
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function send() {
    setBusy(true)
    setMessage('')
    try {
      // Check storage before sending. The link needs this browser's request ID.
      localStorage.getItem(requestKey)
      const { requestId } = await recoveryRequest(connection.config, connection.session, {
        action: 'start', companyId: connection.companyId,
      })
      if (!requestId) throw new Error('Invio del link non confermato.')
      localStorage.setItem(requestKey, JSON.stringify({ requestId, companyId: connection.companyId }))
      setMessage('Link inviato alla casella riservata del titolare. Aprilo entro 15 minuti nello stesso browser.')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Invio del link non riuscito.')
    } finally {
      setBusy(false)
    }
  }

  return <div>
    <button type="button" className="secondary" disabled={busy} onClick={() => void send()}>
      {busy ? 'Invio del link…' : 'Ho dimenticato la password dei blocchi'}
    </button>
    {message && <p role="status">{message}</p>}
  </div>
}

export function PrivatePasswordRecoveryScreen({ config, session, recovery, onClose }: {
  config: CloudAuthConfig
  session: CloudAuthSession
  recovery: NonNullable<ReturnType<typeof readPrivatePasswordRecovery>>
  onClose: () => void
}) {
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    if (password !== repeat) {
      setMessage('Le password non coincidono.')
      return
    }
    if ([...password].length < 8 || new TextEncoder().encode(password).length > 72) {
      setMessage('Scegli una password di almeno 8 caratteri e massimo 72 byte.')
      return
    }
    setBusy(true)
    setMessage('')
    try {
      const result = await recoveryRequest(config, session, { action: 'finish', ...recovery, password })
      if (!result.ok) throw new Error('Salvataggio non confermato.')
      setPassword('')
      setRepeat('')
      try { localStorage.removeItem(requestKey) } catch { /* Il link è già stato consumato sul server. */ }
      setDone(true)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Salvataggio non riuscito.')
    } finally {
      setBusy(false)
    }
  }

  return <main className="cloud-login-shell"><section className="cloud-login-card">
    <h1>{done ? 'Password dei blocchi aggiornata' : 'Reimposta la password dei blocchi'}</h1>
    {!done && <form className="cloud-login-form" onSubmit={save}>
      <label>Nuova password dei blocchi<input type="password" autoComplete="new-password" minLength={8}
        value={password} onChange={event => setPassword(event.target.value)} required /></label>
      <label>Ripeti password<input type="password" autoComplete="new-password" minLength={8}
        value={repeat} onChange={event => setRepeat(event.target.value)} required /></label>
      {message && <p role="alert">{message}</p>}
      <button type="submit" className="primary" disabled={busy}>{busy ? 'Salvataggio…' : 'Salva nuova password'}</button>
    </form>}
    <button type="button" className="secondary" onClick={onClose} disabled={busy}>Torna al gestionale</button>
  </section></main>
}
