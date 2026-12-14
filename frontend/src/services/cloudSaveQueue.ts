/** One writer per page. Failed saves keep the latest complete local snapshot. */
export type CloudSaveState = 'saving' | 'pending' | 'synced' | 'blocked'
export class CloudSaveQueue<T> {
 private pending: {value:T;version:number}|null=null
 private running=false
 private disposed=false
 private batchTimer:ReturnType<typeof setTimeout>|undefined
 private timer:ReturnType<typeof setTimeout>|undefined
 private version=0
 private failures=0
 private send:(value:T)=>Promise<void>
 private report:(state:CloudSaveState,error?:unknown)=>void
 private retryable:(error:unknown)=>boolean
 private readonly batchWindowMs:number
 constructor(send:(value:T)=>Promise<void>,report:(state:CloudSaveState,error?:unknown)=>void,retryable:(error:unknown)=>boolean,batchWindowMs=0){this.batchWindowMs=batchWindowMs;this.send=send;this.report=report;this.retryable=retryable}
 enqueue(value:T,immediate=false){
  this.pending={value,version:++this.version}
  this.failures=0
  this.cancelTimer()
  if (immediate || !this.batchWindowMs) {
   this.retry()
  } else if (!this.running && !this.disposed && this.batchTimer === undefined) {
   // Use a fixed window so a steady stream of edits cannot postpone an upload.
   this.batchTimer = setTimeout(() => {
    this.batchTimer = undefined
    void this.drain()
   }, this.batchWindowMs)
  }
 }
 retry(){this.cancelTimer();this.cancelBatch();void this.drain()}
 dispose(){this.disposed=true;this.cancelTimer();this.cancelBatch()}
 private cancelBatch(){
  if (this.batchTimer !== undefined) clearTimeout(this.batchTimer)
  this.batchTimer = undefined
 }
 private cancelTimer(){if(this.timer!==undefined)clearTimeout(this.timer);this.timer=undefined}
 private async drain(){
  if(this.running||this.disposed||!this.pending)return
  this.running=true
  try{
   while(this.pending&&!this.disposed){
    const task:{value:T;version:number}=this.pending
    this.report('saving')
    try{
     await this.send(task.value)
     if(this.disposed)return
     this.failures=0
     if(this.pending?.version===task.version)this.pending=null
     if(!this.pending)this.report('synced')
    }catch(error){
     if(this.disposed)return
     const automatic=this.retryable(error)
     this.report(automatic?'pending':'blocked',error)
     if(automatic){
      const delay=Math.min(60000,5000*2**Math.min(this.failures++,4))
      this.timer=setTimeout(()=>{this.timer=undefined;void this.drain()},delay)
     }
     return
    }
   }
  }finally{this.running=false}
 }
}
