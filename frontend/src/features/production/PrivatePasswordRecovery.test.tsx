import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { PrivatePasswordRecoveryButton, PrivatePasswordRecoveryScreen, readPrivatePasswordRecovery } from './PrivatePasswordRecovery'

const mock = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../services/cloudSession', () => ({ authenticatedCloudFetch: mock.fetch }))

const connection = {
  companyId: '00000000-0000-4000-8000-000000000001',
  config: { url: 'https://example.test', anonKey: 'key' },
  session: { accessToken: 'token', refreshToken: '', userId: 'owner', email: 'owner@example.test', expiresIn: 3600 },
}
const requestId = '00000000-0000-4000-8000-000000000002'
const code = '00000000-0000-4000-8000-000000000003'
afterEach(() => {
  cleanup()
  mock.fetch.mockReset()
  localStorage.clear()
  history.replaceState(null, '', '/')
})

it('binds the email callback to a request started on this browser', async () => {
  history.replaceState(null, '', '/?code=' + code)
  expect(readPrivatePasswordRecovery()).toBeNull()
  mock.fetch.mockResolvedValueOnce(Response.json({ requestId }))
  render(<PrivatePasswordRecoveryButton connection={connection} />)
  fireEvent.click(screen.getByText('Ho dimenticato la password dei blocchi'))
  expect(await screen.findByText(/Link inviato/)).toBeInTheDocument()
  expect(readPrivatePasswordRecovery()).toEqual({ requestId, code, companyId: connection.companyId })
  expect(JSON.parse(mock.fetch.mock.calls[0][1].body)).toEqual({ action: 'start', companyId: connection.companyId })
})

it('requires matching passwords and sends the email proof to the recovery function', async () => {
  mock.fetch.mockResolvedValueOnce(Response.json({ ok: true }))
  render(<PrivatePasswordRecoveryScreen {...connection} recovery={{ requestId, code, companyId: connection.companyId }}
    onClose={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Nuova password dei blocchi'), { target: { value: 'new-password' } })
  fireEvent.change(screen.getByLabelText('Ripeti password'), { target: { value: 'wrong-password' } })
  fireEvent.click(screen.getByText('Salva nuova password'))
  expect(screen.getByRole('alert')).toHaveTextContent('Le password non coincidono')
  expect(mock.fetch).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText('Ripeti password'), { target: { value: 'new-password' } })
  fireEvent.click(screen.getByText('Salva nuova password'))
  expect(await screen.findByText('Password dei blocchi aggiornata')).toBeInTheDocument()
  expect(JSON.parse(mock.fetch.mock.calls[0][1].body)).toEqual({
    action: 'finish', requestId, code, companyId: connection.companyId, password: 'new-password',
  })
})
