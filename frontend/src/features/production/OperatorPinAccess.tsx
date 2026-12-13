import { QRCodeSVG } from 'qrcode.react'
import { useEffect, useState } from 'react'
import type { CloudAuthConfig, CloudAuthSession } from '../../services/cloudAuth'
import type { PlannerOperator } from '../../types'
import { configureOperatorPin, getOperatorTabletQr, identifyTablet, importTabletPairing, signInWithPin, tabletLink, type TabletPairing } from '../../services/operatorPin'

export function TabletPairingSetup({ onPair }: { onPair: (pairing: TabletPairing) => void }) {
  const [link, setLink] = useState('')
  const [error, setError] = useState(false)

  return <details>
    <summary>Associa tablet</summary>
    <form className="live-login" onSubmit={event => {
      event.preventDefault()
      const pairing = importTabletPairing(link.trim())
      if (pairing) onPair(pairing)
      else setError(true)
    }}>
      <p>Incolla il link personale che ti ha dato l’ufficio. Poi accedi con il PIN che usi già.</p>
      <label>Link personale del tablet
        <input type="text" inputMode="url" autoCapitalize="off" autoComplete="off" spellCheck={false} required value={link}
          onChange={event => { setLink(event.target.value); setError(false) }} />
      </label>
      {error && <p role="alert">Il link non è valido. Chiedi all’ufficio il tuo link personale per il tablet.</p>}
      <button type="submit">Continua con il PIN</button>
    </form>
  </details>
}

export function OperatorPinLogin({ pairing,config,onLogin }:{pairing:TabletPairing;config:CloudAuthConfig;onLogin:(s:CloudAuthSession)=>void}) {
  const [name,setName]=useState('')
  const [pin,setPin]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [identifyAttempt,setIdentifyAttempt]=useState(0)
  useEffect(()=>{ let cancelled=false; setName('');setError(''); void identifyTablet(pairing,config).then(r=>{if(!cancelled)setName(r.name)}).catch(problem=>{if(!cancelled)setError(problem instanceof Error?problem.message:'Collegamento non disponibile. Riprova.')}); return()=>{cancelled=true} },[pairing,config,identifyAttempt])
  return <form className="live-login" onSubmit={async e=>{
    e.preventDefault();if(busy)return;setBusy(true);setError('')
    try { onLogin(await signInWithPin(pairing,pin,config)) }
    catch(e){setError(e instanceof Error?e.message:'Accesso non riuscito.')}
    finally{setPin('');setBusy(false)}
  }}><h2>{name || 'Accesso operatore'}</h2><p>Produzione e programma lavorativo personale.</p>
    <label>PIN personale <input type="password" inputMode="numeric" autoComplete="off" pattern="[0-9]{6}" maxLength={6} minLength={6} value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,''))} required /></label>
    {error && <p role="alert">{error}</p>}{!name&&error&&<button type="button" onClick={()=>setIdentifyAttempt(n=>n+1)}>Riprova collegamento</button>}<button disabled={busy || !name}>{busy?'Accesso…':'Inizia giornata'}</button></form>
}
export function OperatorPinAdmin({companyId,operators,session,config}:{companyId:string;operators:PlannerOperator[];session:CloudAuthSession;config:CloudAuthConfig}) {
  const [operatorId,setOperatorId]=useState(operators.length === 1 ? operators[0].id : '')
  const [pin,setPin]=useState('')
  const [confirm,setConfirm]=useState('')
  const [link,setLink]=useState('')
  const [name,setName]=useState('')
  const [error,setError]=useState('')
  const [busy,setBusy]=useState(false)
  const [copied,setCopied]=useState(false)
  return <section className="live-pin-admin"><h2>Accessi tablet con PIN</h2>
    <p>Un profilo personale per operatore, senza email personale. Il collegamento abilita solo la produzione. Custodisci il link del tablet e comunica il PIN solo al dipendente.</p>
    <form onSubmit={async e=>{
      e.preventDefault();if(busy)return;setError('');setLink('');setCopied(false)
      if(pin!==confirm){setError('I due PIN non coincidono.');return}
      setBusy(true)
      try{const result=await configureOperatorPin(companyId,operatorId,pin,session,config);setName(result.name);setLink(tabletLink({companyId,operatorId,pairing:result.pairing}))}
      catch(e){setError(e instanceof Error?e.message:'Configurazione non riuscita.')}
      finally{setPin('');setConfirm('');setBusy(false)}
    }}><label>Operatore per accesso PIN <select required value={operatorId} onChange={e=>{setOperatorId(e.target.value);setLink('');setError('')}}><option value="">Scegli operatore</option>{operators.filter(o=>o.active).map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select></label>
      <label>Nuovo PIN di 6 cifre <input type="password" autoComplete="new-password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={pin} onChange={e=>setPin(e.target.value.replace(/\D/g,''))} /></label>
      <label>Ripeti il PIN <input type="password" autoComplete="new-password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required value={confirm} onChange={e=>setConfirm(e.target.value.replace(/\D/g,''))} /></label>
      <p>Configurare di nuovo il PIN sostituisce anche il link: dovrai riaprire quello nuovo sul tablet. Il lavoro già registrato resta associato all’operatore.</p>
      <button disabled={busy}>{busy?'Configurazione…':'Attiva PIN e prepara tablet'}</button></form>
    {error && <p role="alert">{error}</p>}
    {link && <div><p>Profilo produzione di {name} pronto. Inquadra il QR con il tablet assegnato.</p><TabletQrImage link={link} name={name} /><label>Link personale del tablet <input readOnly value={link} onFocus={e=>e.target.select()} /></label>
      <button onClick={async()=>{try{await navigator.clipboard.writeText(link);setCopied(true)}catch{setError('Seleziona il link e copialo manualmente.')}}}>{copied?'Link copiato':'Copia link tablet'}</button></div>}
  </section>
}

function TabletQrImage({link, name}: {link: string; name: string}) {
  return <QRCodeSVG value={link} size={256} marginSize={4} title={`QR tablet di ${name}`} role="img" />
}

export type OperatorTabletConnection = {
  companyId: string
  session: CloudAuthSession
  config: CloudAuthConfig
}

export function OperatorTabletQr({operator, connection}: {operator: PlannerOperator; connection: OperatorTabletConnection}) {
  const {companyId, session, config} = connection
  const [result, setResult] = useState<{name: string; pairing: string | null} | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let cancelled = false
    setResult(null)
    setError('')
    void getOperatorTabletQr(companyId, operator.id, session, config).then(value => {
      if (!cancelled) setResult(value)
    }).catch(problem => {
      if (!cancelled) setError(problem instanceof Error ? problem.message : 'QR tablet non disponibile.')
    })
    return () => { cancelled = true }
  }, [companyId, operator.id, session, config, attempt])

  if (error) return <div><p role="alert">{error}</p><button type="button" onClick={() => setAttempt(value => value + 1)}>Riprova</button></div>
  if (!result) return <p role="status">Preparazione QR tablet…</p>
  if (!result.pairing) return <OperatorPinAdmin companyId={companyId} operators={[operator]} session={session} config={config} />

  const link = tabletLink({companyId, operatorId: operator.id, pairing: result.pairing})
  return <div>
    <p>Inquadra il QR con la fotocamera del tablet, apri il collegamento e inserisci il PIN personale di {result.name}.</p>
    <TabletQrImage link={link} name={result.name} />
    <label>Link personale del tablet <input readOnly value={link} onFocus={event => event.target.select()} /></label>
  </div>
}
