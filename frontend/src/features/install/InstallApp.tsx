import { useEffect, useState } from 'react'

type InstallPrompt = Event & { prompt: () => Promise<{ outcome: 'accepted' | 'dismissed' }> }
type AppleNavigator = Navigator & { standalone?: boolean }

const installedMode = () => window.matchMedia?.('(display-mode: standalone)').matches ||
  (navigator as AppleNavigator).standalone === true

export function InstallApp({ production = false }: { production?: boolean }) {
  const [installed, setInstalled] = useState(installedMode)
  const [prompt, setPrompt] = useState<InstallPrompt>()
  const [showHelp, setShowHelp] = useState(false)

  useEffect(() => {
    const rememberPrompt = (event: Event) => {
      event.preventDefault()
      setPrompt(event as InstallPrompt)
    }
    const finish = () => {
      setPrompt(undefined)
      setInstalled(true)
    }
    window.addEventListener('beforeinstallprompt', rememberPrompt)
    window.addEventListener('appinstalled', finish)
    return () => {
      window.removeEventListener('beforeinstallprompt', rememberPrompt)
      window.removeEventListener('appinstalled', finish)
    }
  }, [])

  if (installed) return null

  return <div>
    <button type="button" className="secondary" aria-expanded={showHelp} onClick={async () => {
      if (!prompt) {
        setShowHelp(value => !value)
        return
      }
      setPrompt(undefined)
      try {
        const { outcome } = await prompt.prompt()
        setShowHelp(outcome !== 'accepted')
      } catch {
        setShowHelp(true)
      }
    }}>Installa app</button>
    {showHelp && <div>
      <p><strong>iPhone e iPad</strong><br />In Safari, tocca Condividi, Aggiungi alla schermata Home, Apri come app web, poi Aggiungi.</p>
      <p><strong>Android</strong><br />In Chrome, apri il menu ⋮ e scegli Installa app o Aggiungi a schermata Home.</p>
      {production && <p>Se l’app chiede di associare il tablet, incolla il link personale fornito dall’ufficio e usa il tuo PIN.</p>}
    </div>}
  </div>
}
