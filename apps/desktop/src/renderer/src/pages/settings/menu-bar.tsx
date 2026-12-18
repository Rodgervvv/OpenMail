import { MENU_BAR_DEFAULT, type MenuBarSettings } from '@shared/settings'
import {
  BatteryMediumIcon,
  CheckIcon,
  InboxIcon,
  MailIcon,
  PanelTopIcon,
  SettingsIcon,
  WifiIcon
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useI18n } from '@/lib/i18n'
import { cn } from '@/lib/utils'

const PREVIEW_AVATARS = ['bg-sky-500/80', 'bg-amber-500/80', 'bg-emerald-500/80']

function ToggleSwitch({
  checked,
  disabled,
  label,
  onChange
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: (next: boolean) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        'relative mt-0.5 h-[26px] w-11 shrink-0 rounded-full transition-colors duration-200 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-55',
        checked ? 'bg-primary' : 'bg-muted-foreground/45'
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-0.5 left-0.5 size-[22px] rounded-full bg-white shadow-[0_1px_3px_rgb(0_0_0/25%)] transition-transform duration-200 ease-out',
          checked ? 'translate-x-[18px]' : 'translate-x-0'
        )}
      />
    </button>
  )
}

function MenuBarPreview({ settings }: { settings: MenuBarSettings }): React.JSX.Element {
  const { t } = useI18n()
  return (
    <div
      aria-hidden="true"
      className="relative overflow-hidden rounded-2xl border bg-muted/30 p-4 sm:p-6"
    >
      <div className="mx-auto flex max-w-[340px] flex-col items-center">
        <div className="flex h-9 w-full items-center justify-end gap-2.5 rounded-t-xl border border-b-0 bg-card/85 px-3 text-muted-foreground shadow-xs">
          <BatteryMediumIcon className="size-4" />
          <WifiIcon className="size-3.5" />
          <span className="h-4 w-px bg-border" />
          <span
            className={cn(
              'flex items-center gap-1 rounded-md px-1.5 py-0.5 text-foreground transition-all duration-200',
              settings.enabled ? 'bg-foreground/10' : 'bg-transparent text-muted-foreground/45'
            )}
          >
            <MailIcon className="size-3.5" strokeWidth={1.9} />
            {settings.enabled && settings.showUnreadCount && (
              <span className="text-[11px] font-semibold tabular-nums">3</span>
            )}
          </span>
        </div>

        <div
          className={cn(
            'w-[286px] overflow-hidden rounded-b-2xl rounded-t-lg border bg-popover shadow-xl transition-all duration-300',
            settings.enabled ? 'translate-y-0 opacity-100' : 'translate-y-1 opacity-45 saturate-50'
          )}
        >
          <div className="flex items-center justify-between border-b px-3.5 py-3">
            <span className="text-[13px] font-semibold">OpenMail</span>
            <span className="text-[11px] text-muted-foreground">
              {t('menuBar.unreadCount', { count: 3 })}
            </span>
          </div>
          <div className="space-y-1 p-2">
            {PREVIEW_AVATARS.map((avatar) => (
              <div key={avatar} className="flex items-center gap-2.5 rounded-lg px-1.5 py-1.5">
                <span className={cn('size-7 shrink-0 rounded-full', avatar)} />
                <span className="min-w-0 flex-1 space-y-1.5">
                  <span className="block h-1.5 w-24 rounded-full bg-foreground/25" />
                  <span className="block h-1.5 w-full rounded-full bg-foreground/10" />
                </span>
                <span className="h-1.5 w-7 shrink-0 rounded-full bg-foreground/10" />
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between border-t px-3.5 py-2.5 text-[11px] font-medium">
            <span className="flex items-center gap-1.5">
              <InboxIcon className="size-3.5" />
              {t('menuBar.openInbox')}
            </span>
            <SettingsIcon className="size-3.5 text-muted-foreground" />
          </div>
        </div>
      </div>
    </div>
  )
}

export function SettingsMenuBarPage(): React.JSX.Element {
  const { t, errorMessage } = useI18n()
  const [settings, setSettings] = useState<MenuBarSettings>({ ...MENU_BAR_DEFAULT })
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState<keyof MenuBarSettings | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    window.api.settings
      .get()
      .then((current) => {
        if (!cancelled) setSettings(current.menuBar)
      })
      .catch((err) => {
        if (!cancelled) setError(errorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setLoaded(true)
      })
    return () => {
      cancelled = true
    }
  }, [errorMessage])

  async function update(
    key: keyof MenuBarSettings,
    patch: Partial<MenuBarSettings>
  ): Promise<void> {
    if (saving) return
    const previous = settings
    const next = { ...settings, ...patch }
    setSettings(next)
    setSaving(key)
    setError(null)
    try {
      const saved = await window.api.settings.setMenuBar(next)
      setSettings(saved.menuBar)
    } catch (err) {
      setSettings(previous)
      setError(errorMessage(err))
    } finally {
      setSaving(null)
    }
  }

  return (
    <section className="space-y-8">
      <div>
        <h2 className="text-base font-semibold">{t('menuBar.title')}</h2>
        <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
          {t('menuBar.description')}
        </p>
      </div>

      <div className="rounded-xl border bg-card/60 p-4 shadow-xs">
        <div className="flex items-start justify-between gap-4">
          <div className="flex min-w-0 items-start gap-3">
            <span
              aria-hidden="true"
              className={cn(
                'grid size-9 shrink-0 place-items-center rounded-xl transition-colors',
                settings.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'
              )}
            >
              <PanelTopIcon className="size-[18px]" />
            </span>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold">{t('menuBar.enable')}</div>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                {t('menuBar.enableHint')}
              </p>
            </div>
          </div>
          <ToggleSwitch
            checked={settings.enabled}
            disabled={!loaded || saving !== null}
            label={t('menuBar.enableSwitch')}
            onChange={(next) => void update('enabled', { enabled: next })}
          />
        </div>

        <div
          className={cn(
            'mt-4 ml-12 flex items-start justify-between gap-4 border-t pt-4 transition-opacity duration-200',
            !settings.enabled && 'opacity-55'
          )}
        >
          <div className="min-w-0">
            <div className="text-sm font-medium">{t('menuBar.showUnreadCount')}</div>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {t('menuBar.showUnreadCountHint')}
            </p>
          </div>
          <ToggleSwitch
            checked={settings.showUnreadCount}
            disabled={!loaded || saving !== null || !settings.enabled}
            label={t('menuBar.unreadCountSwitch')}
            onChange={(next) => void update('showUnreadCount', { showUnreadCount: next })}
          />
        </div>

        <div
          role="status"
          aria-live="polite"
          className="mt-4 flex items-center gap-2 text-xs text-muted-foreground"
        >
          <span
            aria-hidden="true"
            className={cn(
              'size-1.5 rounded-full transition-colors',
              settings.enabled ? 'bg-emerald-500' : 'bg-muted-foreground/45'
            )}
          />
          {t(settings.enabled ? 'menuBar.statusOn' : 'menuBar.statusOff')}
        </div>
        {error && (
          <p role="alert" className="mt-3 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>

      <div className="space-y-3">
        <div>
          <h3 className="text-base font-semibold">{t('menuBar.preview')}</h3>
          <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
            {t('menuBar.previewHint')}
          </p>
        </div>
        <MenuBarPreview settings={settings} />
        <ul className="space-y-2.5 pt-1">
          {(['menuBar.tipOpen', 'menuBar.tipActions', 'menuBar.tipResident'] as const).map(
            (key) => (
              <li key={key} className="flex items-start gap-2.5 text-sm text-muted-foreground">
                <span
                  aria-hidden="true"
                  className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-primary/10 text-primary"
                >
                  <CheckIcon className="size-2.5" strokeWidth={2.5} />
                </span>
                <span className="leading-relaxed">{t(key)}</span>
              </li>
            )
          )}
        </ul>
      </div>
    </section>
  )
}
