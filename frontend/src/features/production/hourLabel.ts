export const hourLabel=(s:number|null)=>s===null?'Da configurare':`${Math.floor(Math.abs(s)/3600)} h ${String(Math.floor(Math.abs(s)/60)%60).padStart(2,'0')} min`
