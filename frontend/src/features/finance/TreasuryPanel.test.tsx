import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { emptyData } from '../../services/erp'
import { TreasuryPanel } from './TreasuryPanel'

afterEach(() => { cleanup(); vi.useRealTimers() })

it('shows three separate monthly owner targets and the resulting shortage', () => {
 vi.useFakeTimers({ toFake: ['Date'] })
 vi.setSystemTime(new Date('2027-01-02T12:00:00Z'))
 const data = structuredClone(emptyData)
 data.plannerSettings.ownerWithdrawalAmount = 3000
 data.plannerSettings.ownerWithdrawalPlannedDate = '2027-01-31'
 data.bankAccounts = [{ id: 'bank', name: 'Banca', iban: '', creditLimit: 40000, blockOverLimit: true,
  minimumBalanceAlert: 0, currentBalance: 17000, createdAt: '2027-01-01' }]
 render(<TreasuryPanel data={data} />)
 const forecast = screen.getByText(/Compensi titolare ancora da coprire nei 90 giorni/)
 expect(forecast).toHaveTextContent('15.000,00')
 expect(forecast).toHaveTextContent(/2027-01: 5\.?000,00/)
 expect(forecast).toHaveTextContent(/2027-02: 5\.?000,00/)
 expect(forecast).toHaveTextContent(/2027-03: 5\.?000,00/)
 expect(screen.getByText(/Fabbisogno che resta da coprire/)).toHaveTextContent(/3\.?000,00/)
 expect(data.bankAccounts[0].currentBalance).toBe(17000)
 expect(data.financialEvents).toEqual([])
})
