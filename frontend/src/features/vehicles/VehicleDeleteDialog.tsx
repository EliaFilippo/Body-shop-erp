import { useLayoutEffect, useRef, useState } from 'react'
import { Modal } from '../../components/Modal'
import { productionRpc } from '../../services/liveProduction'
import type { NoticesConnection } from '../production/PhaseNotices'

export function VehicleDeleteDialog({ plate, connection, onDelete, onClose }: {
  plate: string
  connection: NoticesConnection
  onDelete: () => void
  onClose: () => void
}) {
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const request = useRef<AbortController | null>(null)
  const deleteCurrent = useRef(onDelete)

  useLayoutEffect(() => { deleteCurrent.current = onDelete }, [onDelete])
  useLayoutEffect(() => () => { request.current?.abort() }, [])

  return <Modal title={`Elimina vettura · ${plate}`} onClose={onClose}>
    <p>Per eliminare definitivamente questa vettura, conferma con la password dei blocchi.</p>
    <form onSubmit={async event => {
      event.preventDefault()
      if (request.current || !password) return
      const controller = new AbortController()
      request.current = controller
      setBusy(true)
      setError('')
      try {
        const result = await productionRpc<{ ok: boolean; message?: string }>('production_private_password', {
          p_company_id: connection.companyId, p_action: 'unlock', p_password: password,
        }, connection.session, connection.config, undefined, controller.signal)
        if (controller.signal.aborted) return
        if (!result?.ok) throw new Error(result?.message || 'Password dei blocchi non corretta.')
        deleteCurrent.current()
      } catch (problem) {
        if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : 'Eliminazione non riuscita.')
      } finally {
        if (!controller.signal.aborted) {
          request.current = null
          setPassword('')
          setBusy(false)
        }
      }
    }}>
      <label>Password dei blocchi <input type="password" autoComplete="current-password" autoFocus required
        value={password} disabled={busy} onChange={event => setPassword(event.target.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div className="form-actions">
        <button type="button" onClick={onClose}>Annulla</button>
        <button type="submit" className="danger" disabled={busy || !password}>
          {busy ? 'Verifica password…' : 'Conferma eliminazione'}
        </button>
      </div>
    </form>
  </Modal>
}
