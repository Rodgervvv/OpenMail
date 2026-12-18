import type { MessageKey } from '@shared/i18n'
import {
  APP_ICON_STYLES,
  THEME_PREFERENCES,
  type ThemePreference,
  WINDOW_STYLES,
  type WindowStyle
} from '@shared/settings'
import { CheckIcon } from 'lucide-react'
import { APP_ICON_SOURCES } from '@/lib/app-icons'
import { useI18n } from '@/lib/i18n'
import { useTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'

function ChoiceRow({
  label,
  hint,
  active,
  onSelect
}: {
  label: string
  hint: string
  active: boolean
  onSelect: () => void
}): React.JSX.Element {
  return (
    <label
      className={cn(
        'flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors',
        active ? 'border-primary bg-accent/40' : 'hover:bg-accent/30'
      )}
    >
      <input
        type="radio"
        name="appearance-choice"
        checked={active}
        onChange={onSelect}
        className="sr-only"
      />
      <span
        className={cn(
          'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
          active ? 'border-primary bg-primary text-primary-foreground' : 'border-input'
        )}
        aria-hidden
      >
        {active && <CheckIcon className="size-3" />}
      </span>
      <span className="space-y-0.5">
        <span className="block text-sm font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{hint}</span>
      </span>
    </label>
  )
}

export function SettingsAppearancePage(): React.JSX.Element {
  const { t, preference: languagePreference, language, setPreference: setLanguage } = useI18n()
  const {
    preference,
    resolved,
    setPreference,
    windowStyle,
    setWindowStyle,
    iconStyle,
    setIconStyle,
    useSystemAccent,
    setUseSystemAccent
  } = useTheme()

  const currentLanguageName = t(
    language === 'zh-CN' ? 'appearance.languageChinese' : 'appearance.languageEnglish'
  )
  const languageOptions: {
    value: typeof languagePreference
    labelKey: MessageKey
    hint: string
  }[] = [
    {
      value: 'system',
      labelKey: 'appearance.languageSystem',
      hint: t('appearance.languageSystemHint', { language: currentLanguageName })
    },
    {
      value: 'en',
      labelKey: 'appearance.languageEnglish',
      hint: t('appearance.languageEnglishHint')
    },
    {
      value: 'zh-CN',
      labelKey: 'appearance.languageChinese',
      hint: t('appearance.languageChineseHint')
    }
  ]

  return (
    <section className="space-y-8">
      <div className="space-y-3">
        <div>
          <h2 className="text-base font-semibold">{t('appearance.title')}</h2>
          <p className="text-sm text-muted-foreground">
            {t('appearance.description', {
              mode: t(resolved === 'dark' ? 'appearance.modeDark' : 'appearance.modeLight')
            })}
          </p>
        </div>

        <fieldset className="space-y-2">
          <legend className="mb-1 text-xs font-medium tracking-wide text-muted-foreground uppercase">
            {t('appearance.theme')}
          </legend>
          {THEME_PREFERENCES.map((option) => (
            <ChoiceRow
              key={option.value}
              label={t(option.labelKey)}
              hint={t(option.hintKey)}
              active={option.value === preference}
              onSelect={() => setPreference(option.value as ThemePreference)}
            />
          ))}
        </fieldset>
      </div>

      <div className="space-y-3">
        <h3 className="text-base font-semibold">{t('appearance.appIcon')}</h3>
        <fieldset>
          <legend className="sr-only">{t('appearance.appIcon')}</legend>
          <div className="flex flex-wrap gap-4">
            {APP_ICON_STYLES.map((option) => {
              const active = option.value === iconStyle
              return (
                <label
                  key={option.value}
                  className="inline-flex w-20 cursor-pointer flex-col items-center gap-2 py-1"
                >
                  <input
                    type="radio"
                    name="app-icon-style"
                    value={option.value}
                    checked={active}
                    onChange={() => setIconStyle(option.value)}
                    className="peer sr-only"
                  />
                  <img
                    src={APP_ICON_SOURCES[option.value]}
                    alt=""
                    className="size-12 object-contain"
                    draggable={false}
                  />
                  <span
                    className={cn(
                      'flex items-center gap-1 rounded-sm text-xs peer-focus-visible:outline-2 peer-focus-visible:outline-ring',
                      active ? 'font-medium text-primary' : 'text-muted-foreground'
                    )}
                  >
                    {t(option.labelKey)}
                  </span>
                  <CheckIcon
                    className={cn('size-3.5 text-primary', !active && 'invisible')}
                    aria-hidden
                  />
                </label>
              )
            })}
          </div>
        </fieldset>
      </div>

      <div className="space-y-3">
        <div>
          <h3 className="text-base font-semibold">{t('appearance.windowChrome')}</h3>
          <p className="text-sm text-muted-foreground">{t('appearance.windowChromeDescription')}</p>
        </div>
        <fieldset className="space-y-2">
          <legend className="sr-only">{t('appearance.windowChrome')}</legend>
          {WINDOW_STYLES.map((option) => (
            <ChoiceRow
              key={option.value}
              label={t(option.labelKey)}
              hint={t(option.hintKey)}
              active={option.value === windowStyle}
              onSelect={() => setWindowStyle(option.value as WindowStyle)}
            />
          ))}
        </fieldset>
      </div>

      <div className="space-y-3">
        <div>
          <h3 className="text-base font-semibold">{t('appearance.accent')}</h3>
          <p className="text-sm text-muted-foreground">{t('appearance.accentDescription')}</p>
        </div>
        <label className="flex cursor-pointer items-start gap-3 rounded-md border p-3 transition-colors hover:bg-accent/30">
          <input
            type="checkbox"
            checked={useSystemAccent}
            onChange={(e) => setUseSystemAccent(e.target.checked)}
            className="h-4 w-4"
          />
          <span className="space-y-0.5">
            <span className="block text-sm font-medium">{t('appearance.useSystemAccent')}</span>
            <span className="block text-xs text-muted-foreground">
              {t('appearance.useSystemAccentHint')}
            </span>
          </span>
        </label>
      </div>

      <div className="space-y-3">
        <div>
          <h3 className="text-base font-semibold">{t('appearance.language')}</h3>
          <p className="text-sm text-muted-foreground">{t('appearance.languageDescription')}</p>
        </div>
        <fieldset className="space-y-2">
          <legend className="sr-only">{t('appearance.language')}</legend>
          {languageOptions.map((option) => (
            <ChoiceRow
              key={option.value}
              label={t(option.labelKey)}
              hint={option.hint}
              active={option.value === languagePreference}
              onSelect={() => setLanguage(option.value)}
            />
          ))}
        </fieldset>
      </div>
    </section>
  )
}
