import { createClient } from 'npm:@supabase/supabase-js@2.58.0'

const url = Deno.env.get('SUPABASE_URL')!
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
const origin = 'https://eliafilippo.github.io'
const redirect = origin + '/Body-shop-erp/'
const headers = {
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}
const reply = (body: { message?: string; requestId?: string; ok?: boolean }, status = 200) =>
  Response.json(body, { status, headers })
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const invalidLink = 'Link non valido, già usato o scaduto. Richiedine uno nuovo dal gestionale.'
const encoder = new TextEncoder()
const authHeaders = { apikey: anonKey, 'Content-Type': 'application/json' }

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response(null, { headers })
  if (req.method !== 'POST') return reply({ message: 'Comando non valido.' }, 405)
  try {
    const raw = await req.text()
    if (raw.length > 4096) return reply({ message: 'Richiesta troppo grande.' }, 413)
    const { action, companyId, code, password } = JSON.parse(raw)
    if (!uuid.test(companyId ?? '')) return reply({ message: 'Azienda non valida.' }, 400)
    const token = req.headers.get('Authorization')?.match(/^Bearer (\S+)$/i)?.[1]
    if (!token) return reply({ message: 'Accedi con il profilo titolare.' }, 401)

    const db = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const { data: identity, error: loginError } = await db.auth.getUser(token)
    if (loginError || !identity.user) return reply({ message: 'Accedi con il profilo titolare.' }, 401)
    const ownerId = identity.user.id

    if (action === 'start') {
      const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
      const requestId = crypto.randomUUID()
      const { data: email, error } = await db.rpc('production_private_recovery_start', {
        p_company_id: companyId, p_owner_id: ownerId, p_request_id: requestId, p_code_verifier: verifier,
      })
      if (error?.code === '42501') return reply({ message: 'Il recupero non è attivo per questo profilo.' }, 403)
      if (error) return reply({ message: 'Recupero temporaneamente non disponibile.' }, 503)
      if (!email) return reply({ message: 'Attendi un minuto prima di chiedere un altro link.' }, 429)

      const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(verifier))))
      // Use the verification email template, separate from account password recovery.
      const sent = await fetch(url + '/auth/v1/otp?redirect_to=' + encodeURIComponent(redirect), {
        method: 'POST', headers: authHeaders,
        body: JSON.stringify({ email, create_user: false, code_challenge: challenge, code_challenge_method: 's256' }),
      })
      if (!sent.ok) {
        const failure = await sent.json().catch(() => null)
        const errorCode = failure?.error_code ?? sent.headers.get('x-sb-error-code')
        if (errorCode === 'over_email_send_rate_limit') {
          return reply({ message: 'Limite di invio email raggiunto. Attendi prima di richiedere un nuovo link.' }, 429)
        }
        if (sent.status === 429) {
          return reply({ message: 'Troppe richieste ravvicinate. Attendi prima di riprovare.' }, 429)
        }
        return reply({ message: 'Invio del link non riuscito. Riprova più tardi.' }, 503)
      }
      return reply({ requestId })
    }

    if (action !== 'finish' || !uuid.test(code ?? ''))
      return reply({ message: invalidLink }, 400)
    if (typeof password !== 'string' || [...password].length < 8 || encoder.encode(password).length > 72)
      return reply({ message: 'Scegli una password di almeno 8 caratteri e massimo 72 byte.' }, 400)

    const { data: ticket, error } = await db.from('production_private_recovery')
      .select('verified_email, code_verifier, request_id')
      .eq('company_id', companyId).eq('owner_id', ownerId)
      .gte('requested_at', new Date(Date.now() - 15 * 60_000).toISOString()).maybeSingle()
    if (error) return reply({ message: 'Recupero temporaneamente non disponibile.' }, 503)
    if (!ticket?.code_verifier || !ticket.request_id) return reply({ message: invalidLink }, 400)

    // Supabase only redeems this code with the verifier generated for this email request.
    const exchange = await fetch(url + '/auth/v1/token?grant_type=pkce', {
      method: 'POST', headers: authHeaders,
      body: JSON.stringify({ auth_code: code, code_verifier: ticket.code_verifier }),
    })
    if (!exchange.ok) return reply({ message: invalidLink }, 400)

    const proof = await exchange.json()
    try {
      if (proof.user?.id !== ownerId || proof.user.email?.toLowerCase() !== ticket.verified_email)
        return reply({ message: invalidLink }, 400)
      const result = await db.rpc('production_private_recovery_finish', {
        p_company_id: companyId, p_owner_id: ownerId, p_request_id: ticket.request_id,
        p_email: ticket.verified_email, p_new_password: password,
      })
      if (result.error) return reply({ message: 'Salvataggio non riuscito. Richiedi un nuovo link.' }, 503)
      return result.data ? reply({ ok: true }) : reply({ message: invalidLink }, 400)
    } finally {
      if (proof.access_token) await fetch(url + '/auth/v1/logout?scope=local', {
        method: 'POST', headers: { ...authHeaders, Authorization: 'Bearer ' + proof.access_token },
        signal: AbortSignal.timeout(2000),
      }).catch(() => undefined)
    }
  } catch {
    return reply({ message: 'Recupero temporaneamente non disponibile. Riprova.' }, 503)
  }
})
