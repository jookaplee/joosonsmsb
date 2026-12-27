import { lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { Link, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import {
  Building2,
  ChevronRight,
  Download,
  IdCard,
  LogOut,
  ScanLine,
  Upload,
  Cloud,
  CloudOff,
  Columns3,
  Eye,
  Handshake,
  HardDrive,
  Languages,
  LayoutDashboard,
  LayoutGrid,
  Lock,
  Megaphone,
  MessageCircle,
  Monitor,
  Moon,
  RefreshCcw,
  ShoppingBag,
  Sparkles,
  Sun,
  Target,
  TrendingUp,
  UserPlus,
  UserRound,
  Users,
} from 'lucide-react';
import { useI18n } from './lib/i18n.tsx';
import { errorMessage } from './lib/errors.ts';
import { useConfirm, useMeta, useTheme, useToast } from './lib/app-context.tsx';
import { IN_CLAUDE_VIEWER, OWN_THEME, STANDALONE } from './lib/env.ts';
import { api } from './lib/api.ts';
import type { CardSummary, OrderSummary, WaSummary } from '../../shared/types.ts';
import { Loading, Modal } from './components/ui.tsx';
import { useApi } from './lib/useApi.ts';
import { currentAccount, forgetKey, sealedDataset } from './standalone/unlock.ts';
import { agentEngine, useAgent } from './agent/engine.ts';
import { useAgentTyping } from './whatsapp/agent.ts';
import { ScanSheet } from './cards/ScanSheet.tsx';
import { openScan, useCardsVersion } from './cards/reader.ts';
import { ImportChangesModal, exportSavedChanges } from './components/MoveData.tsx';

// Pages carrying a password-protected prospect list can be locked again.
const PROTECTED = STANDALONE && sealedDataset() !== null;

const OverviewPage = lazy(() => import('./pages/OverviewPage.tsx'));
const SalesPage = lazy(() => import('./pages/SalesPage.tsx'));
const MarketingPage = lazy(() => import('./pages/MarketingPage.tsx'));
const PipelinePage = lazy(() => import('./pages/PipelinePage.tsx'));
const DealsPage = lazy(() => import('./pages/DealsPage.tsx'));
const LeadsPage = lazy(() => import('./pages/LeadsPage.tsx'));
const CategoriesPage = lazy(() => import('./pages/CategoriesPage.tsx'));
const CampaignsPage = lazy(() => import('./pages/CampaignsPage.tsx'));
const AccountsPage = lazy(() => import('./pages/AccountsPage.tsx'));
const AccountDetailPage = lazy(() => import('./pages/AccountDetailPage.tsx'));
const TeamPage = lazy(() => import('./pages/TeamPage.tsx'));
const AgentPage = lazy(() => import('./pages/AgentPage.tsx'));
const WhatsAppPage = lazy(() => import('./pages/WhatsAppPage.tsx'));
const OrdersPage = lazy(() => import('./pages/OrdersPage.tsx'));
const CardsPage = lazy(() => import('./pages/CardsPage.tsx'));

type Icon = ComponentType<{ 'aria-hidden'?: boolean }>;

interface NavItem {
  to: string;
  label: string;
  icon: Icon;
  /** Colour of the icon tile (macOS System Settings style). */
  tile: string;
  /** Items waiting for the user (shown as a count). */
  count?: number;
}

const DASHBOARDS = ['/', '/sales', '/marketing'];

/** Dashboard filters carry over between the three dashboards; data pages start clean. */
function keepFilters(from: string, search: string, to: string): string {
  return DASHBOARDS.includes(from) && DASHBOARDS.includes(to) ? search : '';
}

function NavTile({ icon: I, color }: { icon: Icon; color: string }) {
  return (
    <span className="nav-tile" style={{ background: color }} aria-hidden>
      <I aria-hidden />
    </span>
  );
}

export function App() {
  const { t, lang, setLang } = useI18n();
  const { meta, reload } = useMeta();
  const { mode, cycle } = useTheme();
  const toast = useToast();
  const confirm = useConfirm();
  const location = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const [resetKey, setResetKey] = useState(0);

  useEffect(() => setMoreOpen(false), [location.pathname]);
  // "?scan=1" (the installed app's "Scan card" shortcut) opens the camera screen.
  const navigate = useNavigate();
  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get('scan') === '1';
    const fromRouter = new URLSearchParams(location.search).get('scan') === '1';
    if (!fromUrl && !fromRouter) return;
    openScan();
    if (fromRouter) {
      const n = new URLSearchParams(location.search);
      n.delete('scan');
      navigate({ pathname: location.pathname, search: n.toString() }, { replace: true });
    } else window.history.replaceState(window.history.state, '', window.location.pathname);
  }, [location.search, location.pathname, navigate]);
  // The AI agent's autopilot runs while the dashboard is open, whatever the page.
  const agent = useAgent();
  useEffect(() => agentEngine.boot(), []);
  useEffect(() => {
    if (resetKey) agentEngine.touched();
  }, [resetKey]);
  const agentPending = agent.summary?.findings.pending ?? 0;
  // Badges: chats waiting (unread or needing a person) and orders waiting for confirmation.
  // Refreshed on navigation, when the WhatsApp agent finishes, and every 30 seconds.
  const waTyping = useAgentTyping();
  const [badgeTick, setBadgeTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setBadgeTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  const cardsVersion = useCardsVersion();
  const badgeKey = `${resetKey}.${location.pathname}.${location.search}.${waTyping.size}.${badgeTick}.${cardsVersion}`;
  const wa = useApi<WaSummary>('/wa/summary', { k: badgeKey });
  const ord = useApi<OrderSummary>('/orders/summary', { k: badgeKey });
  const cardSum = useApi<CardSummary>('/cards/summary', { k: badgeKey });
  const waUnread = (wa.data?.unread ?? 0) + (wa.data?.needsHuman ?? 0);
  const ordersPending = ord.data?.counts.pending ?? 0;
  const cardsOpen = cardSum.data ? cardSum.data.counts.read + cardSum.data.counts.failed + cardSum.data.counts.new : 0;
  // Server: who is signed in (shows "Sign out"); data can be moved in from an old page.
  const session = useApi<{ auth: boolean; user: string | null }>(STANDALONE ? null : '/session');
  const [importing, setImporting] = useState(false);
  useEffect(() => {
    document.title = `${meta.appName} · ${t('app.subtitle')}`;
  }, [meta.appName, t]);

  const dashboards: NavItem[] = [
    { to: '/', label: t('nav.overview'), icon: LayoutDashboard, tile: 'var(--tile-blue)' },
    { to: '/sales', label: t('nav.sales'), icon: TrendingUp, tile: 'var(--tile-green)' },
    { to: '/marketing', label: t('nav.marketing'), icon: Megaphone, tile: 'var(--tile-orange)' },
  ];
  const manage: NavItem[] = [
    { to: '/pipeline', label: t('nav.pipeline'), icon: Columns3, tile: 'var(--tile-indigo)' },
    { to: '/deals', label: t('nav.deals'), icon: Handshake, tile: 'var(--tile-teal)' },
    { to: '/leads', label: t('nav.leads'), icon: UserPlus, tile: 'var(--tile-pink)' },
    { to: '/cards', label: t('nav.cards'), icon: IdCard, tile: 'var(--tile-teal)', count: cardsOpen },
    { to: '/whatsapp', label: t('nav.whatsapp'), icon: MessageCircle, tile: 'var(--tile-green)', count: waUnread },
    { to: '/orders', label: t('nav.orders'), icon: ShoppingBag, tile: 'var(--tile-orange)', count: ordersPending },
    { to: '/campaigns', label: t('nav.campaigns'), icon: Target, tile: 'var(--tile-purple)' },
    { to: '/accounts', label: t('nav.accounts'), icon: Building2, tile: 'var(--tile-gray)' },
    { to: '/team', label: t('nav.team'), icon: Users, tile: 'var(--tile-blue)' },
    { to: '/agent', label: t('nav.agent'), icon: Sparkles, tile: 'var(--tile-purple)', count: agentPending },
  ];
  const groups = [
    { label: t('nav.dashboards'), items: dashboards },
    { label: t('nav.manage'), items: manage },
  ];
  // Phone tab bar: Overview, Leads, Scan (centre), WhatsApp, More (iOS caps a tab bar at five).
  const all = [...dashboards, ...manage];
  const byPath = (to: string) => all.find((it) => it.to === to)!;
  const tabLeft = [byPath('/'), byPath('/leads')];
  const tabRight = [byPath('/whatsapp')];
  const moreItems = all.filter((it) => !['/', '/leads', '/whatsapp'].includes(it.to));
  const inMore = moreItems.some((it) => location.pathname.startsWith(it.to));

  const exportChanges = async () => {
    try {
      const n = await exportSavedChanges();
      toast(t('move.exported', { n }));
    } catch (e) {
      toast(errorMessage(e, t), 'bad');
    }
  };
  const canExport = STANDALONE && !IN_CLAUDE_VIEWER;
  // A browser-only page imports another page's export into this browser (e.g. old Safari link -> joosons.com).
  const canImport = !STANDALONE || canExport;
  const signedIn = !STANDALONE && !!session.data?.auth;
  const signOut = () => {
    const form = document.createElement('form');
    form.method = 'post';
    form.action = new URL('logout', document.baseURI).toString();
    document.body.appendChild(form);
    form.submit();
  };

  const resetData = async () => {
    if (!(await confirm({ message: t('confirm.reset'), confirmLabel: t('action.resetData'), danger: true }))) return;
    try {
      await api.post('/admin/reset', {});
      reload();
      setResetKey((k) => k + 1);
      setMoreOpen(false);
      toast(t('toast.resetDone'));
    } catch (e) {
      toast(errorMessage(e, t), 'bad');
    }
  };

  // Signed in with an account (a list sealed for accounts): who, and "Log keluar" instead of "Kunci peranti ini".
  const account = PROTECTED ? currentAccount() : null;
  const roleText = account ? account.roles.map((r) => t(`account.role.${r}`)).join(' · ') : '';
  const lockLabel = account ? t('lock.signOut') : t('lock.lockDevice');
  const LockIcon = account ? LogOut : Lock;
  const accountCard = account && (
    <div className="account-card" title={account.locked ? t('account.locked') : undefined}>
      <UserRound aria-hidden />
      <div className="account-text">
        <strong>{account.name}</strong>
        <span>{roleText}</span>
      </div>
    </div>
  );

  const lockDevice = async () => {
    if (!(await confirm({ message: t(account ? 'lock.signOutConfirm' : 'lock.lockConfirm'), confirmLabel: lockLabel }))) return;
    forgetKey();
    window.location.reload();
  };

  const ThemeIcon = mode === 'dark' ? Moon : mode === 'light' ? Sun : Monitor;
  const persistence = useApi<{ mode: 'cloud' | 'device' | 'memory' | 'readonly' }>(STANDALONE ? '/_persistence' : null, { k: resetKey });
  const pmode = persistence.data?.mode;
  const PersistIcon = pmode === 'cloud' ? Cloud : pmode === 'device' ? HardDrive : pmode === 'readonly' ? Eye : CloudOff;
  const persistNote = pmode && (
    <div className="persist-note" title={t(`persist.${pmode}Hint`)} role="status">
      <PersistIcon aria-hidden />
      <span>{t(`persist.${pmode}`)}</span>
    </div>
  );

  return (
    <div className="shell">
      <aside className="sidebar" aria-label={t('nav.aria')}>
        <div className="brand">
          <svg className="brand-mark" viewBox="0 0 32 32" aria-hidden>
            <defs>
              <linearGradient id="brand-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#3a95ff" />
                <stop offset="1" stopColor="#0062e0" />
              </linearGradient>
            </defs>
            <rect width="32" height="32" rx="8" fill="url(#brand-grad)" />
            <rect x="7" y="17" width="4" height="8" rx="2" fill="#fff" />
            <rect x="14" y="12" width="4" height="13" rx="2" fill="#fff" />
            <rect x="21" y="7" width="4" height="18" rx="2" fill="#fff" />
          </svg>
          <div>
            <div className="brand-name">{meta.appName}</div>
            <div className="brand-sub">{t('app.subtitle')}</div>
          </div>
        </div>
        <nav>
          {groups.map((g) => (
            <div className="nav-group" key={g.label}>
              <div className="nav-label">{g.label}</div>
              {g.items.map((it) => (
                <NavLink
                  key={it.to}
                  to={{ pathname: it.to, search: keepFilters(location.pathname, location.search, it.to) }}
                  end={it.to === '/'}
                  className="nav-link"
                >
                  <NavTile icon={it.icon} color={it.tile} />
                  {it.label}
                  {!!it.count && (
                    <span className="nav-count" aria-label={t('agent.kpi.pending')}>
                      {it.count > 99 ? '99+' : it.count}
                    </span>
                  )}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          {accountCard}
          {persistNote}
          <div className="row">
            {OWN_THEME && (
              <button className="btn sm" style={{ flex: 1 }} onClick={cycle} title={t(`theme.${mode}`)}>
                <ThemeIcon aria-hidden />
                {t(`theme.${mode}`)}
              </button>
            )}
            <button className="btn sm" onClick={() => setLang(lang === 'ms' ? 'en' : 'ms')} title={t('lang.switch')} aria-label={t('lang.switch')}>
              <Languages aria-hidden />
              {lang === 'ms' ? 'EN' : 'BM'}
            </button>
          </div>
          {canExport && (
            <button className="btn sm ghost" onClick={() => void exportChanges()} title={t('move.exportHint')}>
              <Download aria-hidden />
              {t('move.export')}
            </button>
          )}
          {canImport && (
            <button className="btn sm ghost" onClick={() => setImporting(true)} title={t(STANDALONE ? 'move.importHintPage' : 'move.importHint')}>
              <Upload aria-hidden />
              {t('move.import')}
            </button>
          )}
          {signedIn && (
            <button className="btn sm ghost" onClick={signOut}>
              <LogOut aria-hidden />
              {t('auth.signOut')}
              {session.data?.user ? ` (${session.data.user})` : ''}
            </button>
          )}
          <button className="btn sm ghost" onClick={resetData}>
            <RefreshCcw aria-hidden />
            {t('action.resetData')}
          </button>
          {PROTECTED && (
            <button className="btn sm ghost" onClick={lockDevice}>
              <LockIcon aria-hidden />
              {lockLabel}
            </button>
          )}
        </div>
      </aside>

      <main className="main" key={resetKey}>
        <Suspense fallback={<Loading />}>
          <Routes>
            <Route path="/" element={<OverviewPage />} />
            <Route path="/sales" element={<SalesPage />} />
            <Route path="/marketing" element={<MarketingPage />} />
            <Route path="/pipeline" element={<PipelinePage />} />
            <Route path="/deals" element={<DealsPage />} />
            <Route path="/leads" element={<LeadsPage />} />
            <Route path="/leads/categories" element={<CategoriesPage />} />
            <Route path="/campaigns" element={<CampaignsPage />} />
            <Route path="/accounts" element={<AccountsPage />} />
            <Route path="/accounts/:id" element={<AccountDetailPage />} />
            <Route path="/team" element={<TeamPage />} />
            <Route path="/agent" element={<AgentPage />} />
            <Route path="/whatsapp" element={<WhatsAppPage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/cards" element={<CardsPage />} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </main>

      {/* iOS tab bar (phones) */}
      <nav className="tabbar" aria-label={t('nav.aria')}>
        {[...tabLeft, null, ...tabRight].map((it) =>
          it ? (
            <NavLink
              key={it.to}
              to={{ pathname: it.to, search: keepFilters(location.pathname, location.search, it.to) }}
              end={it.to === '/'}
              className="tab-item"
            >
              <span className="tab-icon">
                <it.icon aria-hidden />
                {!!it.count && <span className="tab-badge">{it.count > 99 ? '99+' : it.count}</span>}
              </span>
              {it.label}
            </NavLink>
          ) : (
            <button key="scan" className="tab-item tab-scan" onClick={openScan} aria-label={t('card.scanTitle')}>
              <span className="tab-scan-btn">
                <ScanLine aria-hidden />
              </span>
              {t('card.scanShort')}
            </button>
          ),
        )}
        <button className={`tab-item ${inMore ? 'active' : ''}`} onClick={() => setMoreOpen(true)} aria-haspopup="dialog">
          <LayoutGrid aria-hidden />
          {t('nav.more')}
        </button>
      </nav>

      {moreOpen && (
        <Modal title={t('nav.more')} onClose={() => setMoreOpen(false)}>
          <div className="sheet-stack">
            {account && (
              <div className="list-group">
                <div className="list-row account-row" title={account.locked ? t('account.locked') : undefined}>
                  <NavTile icon={UserRound} color="var(--tile-blue)" />
                  <div className="account-text">
                    <strong>{account.name}</strong>
                    <span>{[account.email, account.phone].filter(Boolean).join(' · ')}</span>
                    <span>{roleText}</span>
                  </div>
                </div>
              </div>
            )}
            <div className="list-group">
              {moreItems.map((it) => (
                <Link key={it.to} to={it.to} className="list-row">
                  <NavTile icon={it.icon} color={it.tile} />
                  {it.label}
                  {!!it.count && <span className="nav-count">{it.count > 99 ? '99+' : it.count}</span>}
                  <ChevronRight className="chev" aria-hidden />
                </Link>
              ))}
            </div>
            <div>
              <div className="list-group">
                {OWN_THEME && (
                  <button className="list-row" onClick={cycle}>
                    <NavTile icon={ThemeIcon} color="var(--tile-indigo)" />
                    {t('theme.label')}
                    <span className="value">{t(`theme.name.${mode}`)}</span>
                  </button>
                )}
                <button className="list-row" onClick={() => setLang(lang === 'ms' ? 'en' : 'ms')}>
                  <NavTile icon={Languages} color="var(--tile-blue)" />
                  {t('lang.label')}
                  <span className="value">{lang === 'ms' ? 'Bahasa Malaysia' : 'English'}</span>
                </button>
                {PROTECTED && (
                  <button className="list-row" onClick={lockDevice}>
                    <NavTile icon={LockIcon} color="var(--tile-gray)" />
                    {lockLabel}
                  </button>
                )}
                {canExport && (
                  <button className="list-row" onClick={() => void exportChanges()}>
                    <NavTile icon={Download} color="var(--tile-green)" />
                    {t('move.export')}
                  </button>
                )}
                {canImport && (
                  <button className="list-row" onClick={() => setImporting(true)}>
                    <NavTile icon={Upload} color="var(--tile-green)" />
                    {t('move.import')}
                  </button>
                )}
                {signedIn && (
                  <button className="list-row" onClick={signOut}>
                    <NavTile icon={LogOut} color="var(--tile-gray)" />
                    {t('auth.signOut')}
                    {session.data?.user && <span className="value">{session.data.user}</span>}
                  </button>
                )}
                <button className="list-row" onClick={resetData} style={{ color: 'var(--critical-text)' }}>
                  <NavTile icon={RefreshCcw} color="var(--tile-pink)" />
                  {t('action.resetData')}
                </button>
              </div>
              {persistNote && <div className="list-caption">{persistNote}</div>}
            </div>
          </div>
        </Modal>
      )}
      <ScanSheet />
      {importing && <ImportChangesModal onClose={() => setImporting(false)} />}
    </div>
  );
}
