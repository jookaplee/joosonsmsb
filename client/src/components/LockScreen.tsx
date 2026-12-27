import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CircleAlert, Eye, EyeOff, KeyRound, Languages, LoaderCircle, MessageCircle, ShieldCheck, UserRound, Users } from 'lucide-react';
import { useI18n } from '../lib/i18n.tsx';
import { sealedDataset, unlockWithAccount, unlockWithPassword, unlockWithSavedKey } from '../standalone/unlock.ts';
import type { AnySealedDataset } from '../../../shared/dataset-crypto.ts';
import { BrandMark } from './BrandMark.tsx';

/**
 * Shows the app only once a password-protected prospect list has been opened:
 * by signing in with an account (email or phone number + password), or with
 * the list's password on pages sealed with one. Pages without one render straight away.
 */
export function DatasetGate({ children }: { children: ReactNode }) {
  const sealed = useMemo(sealedDataset, []);
  const [state, setState] = useState<'checking' | 'locked' | 'open'>(sealed ? 'checking' : 'open');

  useEffect(() => {
    if (!sealed) return;
    let live = true;
    unlockWithSavedKey(sealed).then(
      (ok) => live && setState(ok ? 'open' : 'locked'),
      () => live && setState('locked'),
    );
    return () => {
      live = false;
    };
  }, [sealed]);

  if (state === 'open') return <>{children}</>;
  if (state === 'checking') return <div className="auth" aria-busy="true" />;
  return <LockScreen sealed={sealed!} onOpen={() => setState('open')} />;
}

function LockScreen({ sealed, onOpen }: { sealed: AnySealedDataset; onOpen: () => void }) {
  const { t, lang, setLang } = useI18n();
  const accounts = sealed.v === 2;
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.title = `JOOSONS · ${t(accounts ? 'auth.title' : 'lock.title')}`;
  }, [t, accounts]);

  const ready = !!password.trim() && (!accounts || !!login.trim());

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = sealed.v === 2 ? await unlockWithAccount(sealed, login, password, remember) : await unlockWithPassword(sealed, password, remember);
      if (ok) {
        onOpen();
        return;
      }
      setError(t(accounts ? 'auth.wrong' : 'lock.wrong'));
      passwordRef.current?.select();
    } catch {
      setError(t('lock.unsupported'));
    }
    setBusy(false);
  };

  return (
    <main className="auth">
      <div className="auth-card">
        <aside className="auth-brand">
          <BrandMark className="auth-brand-mark" tone="white" />
          <div>
            <div className="auth-brand-name">JOOSONS</div>
            <div className="auth-brand-sub">{t('app.subtitle')}</div>
          </div>
          <p className="auth-brand-tag">{t('auth.tagline')}</p>
          <ul className="auth-points">
            <li>
              <Users aria-hidden />
              {t('auth.point.leads')}
            </li>
            <li>
              <MessageCircle aria-hidden />
              {t('auth.point.whatsapp')}
            </li>
            <li>
              <ShieldCheck aria-hidden />
              {t('auth.point.secure')}
            </li>
          </ul>
          <div className="auth-brand-foot">© {new Date().getFullYear()} Joosons Group</div>
        </aside>

        <form className="auth-form" onSubmit={submit} noValidate>
          <div className="auth-head">
            <div className="auth-head-brand">
              <BrandMark className="auth-head-mark" />
              <div>
                <div className="auth-brand-name">JOOSONS</div>
                <div className="auth-brand-sub">{t('app.subtitle')}</div>
              </div>
            </div>
            <h1>{t(accounts ? 'auth.title' : 'lock.title')}</h1>
            <p>{t(accounts ? 'auth.intro' : 'lock.intro')}</p>
          </div>

          {accounts ? (
            <div className="auth-field">
              <label htmlFor="auth-id">{t('auth.id')}</label>
              <div className="auth-input">
                <UserRound aria-hidden />
                <input
                  id="auth-id"
                  type="text"
                  inputMode="email"
                  name="username"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  placeholder={t('auth.idPlaceholder')}
                  value={login}
                  onChange={(e) => setLogin(e.target.value)}
                  aria-invalid={!!error}
                  aria-describedby={error ? 'auth-error' : undefined}
                  autoFocus
                />
              </div>
            </div>
          ) : (
            /* Lets the browser's password manager offer to save and fill the password. */
            <input type="text" name="username" autoComplete="username" value="JOOSONS" readOnly hidden />
          )}

          <div className="auth-field">
            <label htmlFor="auth-password">{t('auth.password')}</label>
            <div className="auth-input">
              <KeyRound aria-hidden />
              <input
                ref={passwordRef}
                id="auth-password"
                type={show ? 'text' : 'password'}
                name="password"
                autoComplete="current-password"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                placeholder={t('auth.passwordPlaceholder')}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                aria-invalid={!!error}
                aria-describedby={error ? 'auth-error' : undefined}
                autoFocus={!accounts}
              />
              <button
                type="button"
                className="auth-eye"
                onClick={() => setShow(!show)}
                aria-label={t(show ? 'auth.hide' : 'auth.show')}
                aria-pressed={show}
                title={t(show ? 'auth.hide' : 'auth.show')}
              >
                {show ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
              </button>
            </div>
          </div>

          {error && (
            <div id="auth-error" className="auth-error" role="alert">
              <CircleAlert aria-hidden />
              <span>{error}</span>
            </div>
          )}

          <label className="auth-remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            {t('auth.remember')}
          </label>

          <button className="btn primary auth-submit" type="submit" disabled={busy || !ready}>
            {busy && <LoaderCircle className="spin" aria-hidden />}
            {busy ? t('auth.checking') : t(accounts ? 'auth.signIn' : 'lock.open')}
          </button>

          <div className="auth-foot">
            <span>{t(accounts ? 'auth.help' : 'lock.help')}</span>
            <button type="button" className="auth-lang" onClick={() => setLang(lang === 'ms' ? 'en' : 'ms')} title={t('lang.switch')}>
              <Languages aria-hidden />
              {lang === 'ms' ? 'English' : 'Bahasa Malaysia'}
            </button>
          </div>
        </form>
      </div>
    </main>
  );
}
