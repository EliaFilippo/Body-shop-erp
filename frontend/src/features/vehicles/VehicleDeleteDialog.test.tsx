import { act, fireEvent, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { productionRpc } from '../../services/liveProduction'
import type { NoticesConnection } from '../production/PhaseNotices'
import { VehicleDeleteDialog } from './VehicleDeleteDialog'

vi.mock('../../services/liveProduction', () => ({ productionRpc: vi.fn() }))

const connection = {
  companyId: 'company', session: { accessToken: 'test' }, config: { url: 'https://example.test', anonKey: 'key' },
} as NoticesConnection

it('elimina la vettura solo dopo una verifica riuscita della password', async () => {
  const remove = vi.fn()
  vi.mocked(productionRpc).mockResolvedValueOnce({ ok: false, message: 'Password errata' }).mockResolvedValueOnce({ ok: true })
  render(<VehicleDeleteDialog plate="TEST001" connection={connection} onDelete={remove} onClose={vi.fn()} />)
  const input = screen.getByLabelText('Password dei blocchi')
  const confirm = screen.getByRole('button', { name: 'Conferma eliminazione' })
  expect(confirm).toBeDisabled()
  fireEvent.change(input, { target: { value: 'errata' } })
  fireEvent.click(confirm)
  expect(await screen.findByRole('alert')).toHaveTextContent('Password errata')
  expect(remove).not.toHaveBeenCalled()
  expect(input).toHaveValue('')
  fireEvent.change(input, { target: { value: 'prova-corretta' } })
  await act(async () => fireEvent.click(confirm))
  expect(remove).toHaveBeenCalledTimes(1)
  expect(productionRpc).toHaveBeenLastCalledWith('production_private_password', {
    p_company_id: 'company', p_action: 'unlock', p_password: 'prova-corretta',
  }, connection.session, connection.config, undefined, expect.any(AbortSignal))
})

it('annulla la richiesta se si chiude la finestra mentre la verifica è in corso', async () => {
  let complete!: (result: { ok: boolean }) => void
  vi.mocked(productionRpc).mockReturnValueOnce(new Promise(resolve => { complete = resolve }))
  const remove = vi.fn()
  const { unmount } = render(<VehicleDeleteDialog plate="TEST001" connection={connection} onDelete={remove} onClose={vi.fn()} />)
  fireEvent.change(screen.getByLabelText('Password dei blocchi'), { target: { value: 'prova-corretta' } })
  fireEvent.click(screen.getByRole('button', { name: 'Conferma eliminazione' }))
  unmount()
  await act(async () => complete({ ok: true }))
  expect(remove).not.toHaveBeenCalled()
})
