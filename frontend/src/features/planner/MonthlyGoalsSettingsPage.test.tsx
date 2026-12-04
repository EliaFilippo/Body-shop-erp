import {render,screen,fireEvent} from '@testing-library/react'
import {it,expect,vi} from 'vitest'
import {MonthlyGoalsSettingsPage} from './MonthlyGoalsSettingsPage'
import {emptyData} from '../../services/erp'
it('preserves the margin goal including general expenses independently of owner withdrawal',()=>{
 const data=structuredClone(emptyData)
 data.plannerSettings.monthlyMarginGoal=12000
 data.plannerSettings.ownerWithdrawalAmount=3000
 const save=vi.fn()
 render(<MonthlyGoalsSettingsPage data={data} onSave={save}/> )
 fireEvent.click(screen.getByText('Salva obiettivi'))
 expect(save.mock.calls[0][0].monthlyMarginGoal).toBe(12000)
 expect(save.mock.calls[0][0].monthlyGoalHistory[0].marginGoal).toBe(12000)
})

it('editing a past month preserves the live margin goal and the full history',()=>{
 const data=structuredClone(emptyData)
 data.plannerSettings.monthlyMarginGoal=12000
 data.plannerSettings.monthlyRevenueGoal=20000
 data.plannerSettings.ownerWithdrawalAmount=3000
 data.plannerSettings.monthlyGoalHistory=Array.from({length:13},(_,i)=>({
   id:'old-'+i, monthKey:i===12?'2021-01':'2020-'+String(i+1).padStart(2,'0'),
   revenueGoal:10000, revenueActual:0, marginGoal:8000, marginActual:0, forecastRevenue:10000, ownerWithdrawalAmount:1000,
   updatedAt:'2021-01-01T00:00:00Z',
 }))
 const before=JSON.stringify(data)
 const save=vi.fn()
 render(<MonthlyGoalsSettingsPage data={data} onSave={save}/>)
 fireEvent.change(screen.getByLabelText('Mese di riferimento'),{target:{value:'2020-01'}})
 fireEvent.click(screen.getByText('Salva obiettivi'))
 const persisted=save.mock.calls[0][0]
 expect(persisted.monthlyMarginGoal).toBe(12000)
 expect(persisted.monthlyRevenueGoal).toBe(20000)
 expect(persisted.ownerWithdrawalAmount).toBe(3000)
 expect(persisted.monthlyGoalHistory).toHaveLength(13)
 expect(persisted.monthlyGoalHistory.find((record:{monthKey:string})=>record.monthKey==='2020-01')).toMatchObject({id:'old-0',marginGoal:8000})
 expect(JSON.stringify(data)).toBe(before)
 const liveMonth=new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome',year:'numeric',month:'2-digit'}).format(new Date())
 fireEvent.change(screen.getByLabelText('Mese di riferimento'),{target:{value:liveMonth}})
 fireEvent.click(screen.getByText('Salva obiettivi'))
 expect(save.mock.calls[1][0].monthlyMarginGoal).toBe(12000)
 expect(save.mock.calls[1][0].monthlyGoalHistory).toHaveLength(14)
})
