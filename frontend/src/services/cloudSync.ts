import { authenticatedCloudFetch } from './cloudSession'
import type { ErpData } from '../types'
import type { CloudAuthConfig, CloudAuthSession } from './cloudAuth'

export interface CloudSnapshot {
  companyId: string
  revision: number
  payload: ErpData
  updatedAt: string
}

interface CloudSnapshotRow {
  company_id?: string
  revision?: number
  payload?: ErpData
  updated_at?: string
  message?: string
}

export class CloudSnapshotConflictError extends Error {
  constructor() {
    super('Un altro dispositivo ha aggiornato l’archivio. Le tue modifiche restano salvate sul PC; occorre confrontarle prima di sincronizzare.')
    this.name = 'CloudSnapshotConflictError'
  }
}

export class CloudSyncRequestError extends Error {
  readonly status:number
  constructor(message:string,status:number){super(message);this.status=status;this.name='CloudSyncRequestError'}
}
export function canRetryCloudSave(error:unknown):boolean {
  if(error instanceof CloudSnapshotConflictError)return false
  if(error instanceof CloudSyncRequestError)return error.status===408||error.status===429||error.status>=500
  if(error instanceof Error && error.name==='CloudSessionExpiredError')return false
  return error instanceof TypeError || (error instanceof Error && !/permessi|negato|non valida|conferma.*non valida/i.test(error.message))
}

const headers = (session: Pick<CloudAuthSession, 'accessToken'>, config: CloudAuthConfig) => ({
  'Content-Type': 'application/json',
  apikey: config.anonKey,
  Authorization: `Bearer ${session.accessToken}`,
})

function normalizeRow(row: CloudSnapshotRow): CloudSnapshot {
  if (!row.company_id || !row.payload) throw new Error('Snapshot cloud non valido.')
  return { companyId: row.company_id, revision: Math.max(0, Number(row.revision ?? 0)), payload: row.payload, updatedAt: String(row.updated_at ?? '') }
}

// Cache only acknowledged versions; never diff against an optimistic local save.
const acknowledged = new Map<string, CloudSnapshot>()
const archiveKey = (company: string, session: Pick<CloudAuthSession, 'accessToken'> & {userId?:string}, config: CloudAuthConfig) => `${config.url}|${company}|${session.userId??session.accessToken}`
export function clearCloudSnapshotCache() { acknowledged.clear() }
function remember(key: string, snapshot: CloudSnapshot) {
  acknowledged.set(key, structuredClone(snapshot))
  if (acknowledged.size > 4) acknowledged.delete(acknowledged.keys().next().value!)
}
export function sameSnapshotValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v,i) => sameSnapshotValue(v,b[i]))
  const aa=a as Record<string,unknown>, bb=b as Record<string,unknown>
  const keys=Object.keys(aa).filter(k=>aa[k]!==undefined), other=Object.keys(bb).filter(k=>bb[k]!==undefined)
  return keys.length===other.length && keys.every(k=>Object.hasOwn(bb,k) && sameSnapshotValue(aa[k],bb[k]))
}

async function responseMessage(response: Response) {
  let code: unknown
  try {
    const payload = await response.json() as { code?: unknown } | null
    code = payload?.code
  } catch {
    // Anche una risposta non JSON deve produrre un messaggio comprensibile.
  }
  if (response.status === 401) return 'La sessione cloud non è valida o è scaduta. Accedi di nuovo al gestionale.'
  if (response.status === 403 || code === '42501') return 'Accesso ai dati cloud negato. Occorre verificare i permessi del gestionale su Supabase.'
  return `Sincronizzazione cloud non riuscita (errore ${response.status}). Riprova tra poco.`
}

export async function loadCloudSnapshot(companyId: string, session: Pick<CloudAuthSession, 'accessToken'>, config: CloudAuthConfig, fetcher: typeof fetch = fetch): Promise<CloudSnapshot | null> {
  const query = new URLSearchParams({ company_id: `eq.${companyId}`, select: 'company_id,revision,payload,updated_at', limit: '1' })
  const response = await authenticatedCloudFetch(`${config.url}/rest/v1/erp_snapshots?${query}`, {
    headers: headers(session, config), signal: AbortSignal.timeout(20000),
  }, session, config, fetcher)
  if (!response.ok) throw new CloudSyncRequestError(await responseMessage(response),response.status)
  const rows = await response.json() as CloudSnapshotRow[]
  if (!rows[0]) return null
  const snapshot=normalizeRow(rows[0])
  remember(archiveKey(companyId,session,config),snapshot)
  return snapshot
}

export async function createCloudSnapshot(companyId: string, data: ErpData, session: Pick<CloudAuthSession, 'accessToken' | 'userId'>, config: CloudAuthConfig, fetcher: typeof fetch = fetch): Promise<CloudSnapshot> {
  const response = await authenticatedCloudFetch(`${config.url}/rest/v1/erp_snapshots`, {
    method: 'POST',
    signal: AbortSignal.timeout(20000),
    headers: { ...headers(session, config), Prefer: 'return=representation' },
    body: JSON.stringify({ company_id: companyId, revision: 1, payload: data, updated_by: session.userId }),
  }, session, config, fetcher)
  if (response.status === 409) throw new CloudSnapshotConflictError()
  if (!response.ok) throw new CloudSyncRequestError(await responseMessage(response),response.status)
  const rows = await response.json() as CloudSnapshotRow[]
  if (!rows[0]) throw new Error('Supabase non ha restituito lo snapshot creato.')
  const snapshot=normalizeRow(rows[0])
  remember(archiveKey(companyId,session,config),snapshot)
  return snapshot
}

export async function updateCloudSnapshot(companyId: string, expectedRevision: number, data: ErpData, session: Pick<CloudAuthSession, 'accessToken' | 'userId'>, config: CloudAuthConfig, fetcher: typeof fetch = fetch): Promise<CloudSnapshot> {
  const key=archiveKey(companyId,session,config)
  const baseline=acknowledged.get(key)
  const values=data as unknown as Record<string,unknown>
  const base=baseline?.revision===expectedRevision ? baseline.payload as unknown as Record<string,unknown> : undefined
  const changes: Record<string,unknown>=Object.create(null)
  for (const field of Object.keys(values)) {
    if(values[field]!==undefined && (!base || !sameSnapshotValue(values[field],base[field]))) changes[field]=values[field]
  }
  const removeKeys=base ? Object.keys(base).filter(field=>values[field]===undefined) : []
  // Local revision metadata and a planner clock tick need no cloud write on their own.
  if(baseline && base && [...Object.keys(changes), ...removeKeys].every(field=>['dbRevision','dbUpdatedAt','productionPlanningSampleAt'].includes(field)))
    return {...baseline,payload:structuredClone(data)}
  // Capture before awaiting: callers may continue editing while the request runs.
  const sent=structuredClone(data)
  const privateChanges=structuredClone(changes)
  const response=await authenticatedCloudFetch(`${config.url}/rest/v1/rpc/erp_update_snapshot_sections`,{
    method:'POST',headers:headers(session,config),
    body:JSON.stringify({p_company_id:companyId,p_expected_revision:expectedRevision,p_changes:changes,p_remove_keys:removeKeys}),
  }, session, config, fetcher)
  if (!response.ok) throw new CloudSyncRequestError(await responseMessage(response),response.status)
  const rows=await response.json() as CloudSnapshotRow[]
  if (!rows[0]) {
    const remote=await loadCloudSnapshot(companyId,session,config,fetcher)
    const business=(value:ErpData)=>Object.fromEntries(Object.entries(value).filter(([field])=>!['dbRevision','dbUpdatedAt'].includes(field)))
    if(remote && sameSnapshotValue(business(remote.payload),business(sent)))return remote
    throw new CloudSnapshotConflictError()
  }
  if(rows[0].company_id!==companyId || Number(rows[0].revision)!==expectedRevision+1) throw new Error('Conferma del salvataggio cloud non valida. I dati locali sono conservati.')
  const saved: CloudSnapshot={companyId,revision:expectedRevision+1,payload:sent,updatedAt:String(rows[0].updated_at??'')}
  // Keep an isolated acknowledged baseline, sharing only private unchanged sections.
  // In particular a customer edit must not clone years of unchanged program history twice.
  if(base && baseline){
    const payload={...baseline.payload,...privateChanges} as unknown as Record<string,unknown>
    for(const field of removeKeys)delete payload[field]
    acknowledged.set(key,{...saved,payload:payload as unknown as ErpData})
  }else remember(key,saved)
  return saved
}

const pendingKey = (companyId: string) => `body-shop-erp.pending-cloud-save.v1:${companyId}`
export function markPendingCloudSave(companyId: string): string {
  const token = crypto.randomUUID()
  localStorage.setItem(pendingKey(companyId), token)
  return token
}
export function pendingCloudSaveToken(companyId: string): string | null {
  return localStorage.getItem(pendingKey(companyId))
}
export function hasPendingCloudSave(companyId: string): boolean {
  return Boolean(pendingCloudSaveToken(companyId))
}
export function clearPendingCloudSave(companyId: string, token?: string) {
  if (!token || localStorage.getItem(pendingKey(companyId)) === token) localStorage.removeItem(pendingKey(companyId))
}
