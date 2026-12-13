import { authenticatedCloudFetch, requireTabletPin } from './cloudSession'
import type { CloudAuthConfig, CloudAuthSession } from './cloudAuth'
export interface TabletPairing { companyId: string; operatorId: string; pairing: string }
const pairingKey = 'body-shop-erp.tablet-pairing.v1'
export function validPairing(value: unknown): value is TabletPairing {
  const p = value as TabletPairing | null
  return !!p && /^[0-9a-f-]{36}$/i.test(p.companyId) && typeof p.operatorId==='string' && !!p.operatorId && p.operatorId.length<=128 && /^[a-f0-9]{64}$/.test(p.pairing)
}
function pairingFromFragment(fragment: string): TabletPairing | null {
  const params = new URLSearchParams(fragment.slice(1))
  const incoming = { companyId:params.get('company') || '',operatorId:params.get('operator') || '',pairing:params.get('tablet') || '' }
  return validPairing(incoming) ? incoming : null
}
function saveTabletPairing(pairing: TabletPairing) {
  let stored = false
  try { localStorage.setItem(pairingKey, JSON.stringify(pairing)); stored = true } catch { /* The current page can still use the pairing. */ }
  try { requireTabletPin() } catch { /* The React session is also cleared by the activation handler. */ }
  return stored
}
export function readTabletPairing(): TabletPairing | null {
  const incoming = pairingFromFragment(location.hash)
  if (incoming) {
    if (saveTabletPairing(incoming)) {
      try { history.replaceState(null,'',location.pathname+location.search) } catch { /* The personal link remains usable. */ }
    }
    return incoming
  }
  try {
    const stored:unknown=JSON.parse(localStorage.getItem(pairingKey)||'null')
    return validPairing(stored)?stored:null
  } catch { return null }
}
export function importTabletPairing(link: string): TabletPairing | null {
  let url: URL
  try { url = new URL(link) } catch { return null }
  const production = new URL('production.html', new URL(import.meta.env.BASE_URL, location.origin))
  if (url.origin !== production.origin || url.pathname !== production.pathname || url.username || url.password) return null
  const pairing = pairingFromFragment(url.hash)
  if (pairing) saveTabletPairing(pairing)
  return pairing
}
export function tabletLink(pairing:TabletPairing, baseUrl = new URL('production.html',new URL(import.meta.env.BASE_URL,location.origin)).href) {
  return `${baseUrl}#${new URLSearchParams({ company:pairing.companyId,operator:pairing.operatorId,tablet:pairing.pairing })}`
}
async function callPin<T>(body:Record<string,unknown>,config:CloudAuthConfig,session?:CloudAuthSession,fetcher:typeof fetch=fetch):Promise<T> {
  try {
  const request:RequestInit={ method:'POST',headers:{ 'Content-Type':'application/json',apikey:config.anonKey,
    Authorization:`Bearer ${session?.accessToken ?? config.anonKey}` },body:JSON.stringify(body),signal:AbortSignal.timeout(30000) }
  const res=session?await authenticatedCloudFetch(`${config.url}/functions/v1/operator-pin`,request,session,config,fetcher):await fetcher(`${config.url}/functions/v1/operator-pin`,request)
  const payload=await res.json()
  if (!res.ok) throw new Error(payload.message || 'Accesso PIN non ancora attivato. Contatta il titolare.')
  return payload as T
  } catch(error) {
    const failure=error as {name?:string;message?:string}|null
    if(failure && (['AbortError','TimeoutError'].includes(failure.name??'') || /fetch is aborted/i.test(failure.message??''))) throw new Error('Il cloud sta impiegando troppo tempo. Verifica la connessione e riprova: non è una conferma di PIN errato.')
    if(error instanceof TypeError) throw new Error('Collegamento al cloud non disponibile. Verifica Wi-Fi o rete mobile e riprova.')
    throw error
  }
}
export const identifyTablet=(pairing:TabletPairing,config:CloudAuthConfig) => callPin<{name:string}>({ action:'identify',...pairing },config)
export async function signInWithPin(pairing:TabletPairing,pin:string,config:CloudAuthConfig,fetcher:typeof fetch=fetch) {
  if (!/^\d{6}$/.test(pin)) throw new Error('Inserisci il PIN di 6 cifre.')
  return callPin<CloudAuthSession>({ action:'login',...pairing,pin },config,undefined,fetcher)
}
export async function configureOperatorPin(companyId:string,operatorId:string,pin:string,session:CloudAuthSession,config:CloudAuthConfig,fetcher:typeof fetch=fetch) {
  if (!/^\d{6}$/.test(pin) || /^(\d)\1{5}$/.test(pin) || ['123456','654321'].includes(pin)) throw new Error('Scegli un PIN di 6 cifre non ripetute o consecutive.')
  return callPin<{name:string;pairing:string}>({ action:'configure',companyId,operatorId,pin },config,session,fetcher)
}

export function getOperatorTabletQr(companyId: string, operatorId: string, session: CloudAuthSession, config: CloudAuthConfig, fetcher: typeof fetch = fetch) {
  return callPin<{name: string; pairing: string | null}>({ action: 'tablet-qr', companyId, operatorId }, config, session, fetcher)
}
