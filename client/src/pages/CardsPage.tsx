import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Contact, IdCard, MessageCircle, Phone, ScanLine, Smartphone } from 'lucide-react';
import type { CardRow, CardSummary, Paged } from '../../../shared/types.ts';
import { primaryPhone } from '../../../shared/cards.ts';
import { useApi } from '../lib/useApi.ts';
import { useI18n } from '../lib/i18n.tsx';
import { useDebounced } from '../lib/useDebounced.ts';
import { CAN_DOWNLOAD, IN_CLAUDE_VIEWER, STANDALONE } from '../lib/env.ts';
import { ErrorState, Loading, Modal, PageHeader, Pager, SearchInput } from '../components/ui.tsx';
import { CardPhoto } from '../cards/CardPhoto.tsx';
import { CardReview } from '../cards/CardReview.tsx';
import { openScan, readerWhere, useCardsVersion, useReading } from '../cards/reader.ts';
import { downloadVCards, telUrl, whatsappUrl } from '../cards/share.ts';
import { useInstall } from '../lib/install.ts';
import { api } from '../lib/api.ts';
import { PhoneQr } from '../cards/PhoneQr.tsx';
import { sealedDataset } from '../standalone/unlock.ts';

type Filter = 'all' | 'open' | 'saved' | 'failed';
const PAGE_SIZE = 30;

export default function CardsPage() {
  const { t, fmt } = useI18n();
  const [params, setParams] = useSearchParams();
  const filter = (['open', 'saved', 'failed'].includes(params.get('status') ?? '') ? params.get('status') : 'all') as Filter;
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [openId, setOpenId] = useState<number | null>(null);
  const version = useCardsVersion();
  const reading = useReading();
  const q = useDebounced(search);
  const query = useMemo(() => ({ status: filter === 'all' ? undefined : filter, search: q }), [filter, q]);
  useEffect(() => setPage(1), [query]);
  const list = useApi<Paged<CardRow>>('/cards', { ...query, page, pageSize: PAGE_SIZE, v: version, r: reading.size });
  const summary = useApi<CardSummary>('/cards/summary', { v: version, r: reading.size });
  const where = readerWhere(summary.data);
  const install = useInstall();

  const setFilter = (f: Filter) => {
    const n = new URLSearchParams(params);
    if (f === 'all') n.delete('status');
    else n.set('status', f);
    setParams(n, { replace: true });
  };
  const c = summary.data?.counts;
  const open = c ? c.new + c.reading + c.read + c.failed : undefined;

  const exportAll = async () => {
    const all = await api.get<Paged<CardRow>>('/cards', { status: 'saved', pageSize: 500 });
    downloadVCards(
      all.rows.filter((r) => r.fields).map((r) => ({ fields: r.fields!, note: r.source })),
      `kad-nama-${new Date().toISOString().slice(0, 10)}`,
    );
  };

  return (
    <div className="page">
      <PageHeader
        title={t('card.pageTitle')}
        subtitle={t('card.pageSubtitle')}
        actions={
          <>
            {CAN_DOWNLOAD && !!c?.saved && (
              <button className="btn" onClick={() => void exportAll()}>
                <Contact aria-hidden />
                {t('card.exportContacts')}
              </button>
            )}
            <button className="btn primary" onClick={openScan}>
              <ScanLine aria-hidden />
              {t('card.scan')}
            </button>
          </>
        }
      />
      <div className="stack">
        <PhoneQr deviceOnly={STANDALONE} signIn={!STANDALONE || sealedDataset() !== null} />
        {install.canShow && (
          <div className="notice install-note" role="note">
            <Smartphone aria-hidden />
            <div>
              <strong>{t('pwa.title')}</strong>
              <div className="small">{install.ios ? t('pwa.ios') : !install.phone ? t('pwa.desktop') : install.prompt ? t('pwa.android') : t('pwa.other')}</div>
            </div>
            {install.prompt && (
              <button className="btn sm primary" onClick={() => void install.prompt?.()}>
                {t('pwa.install')}
              </button>
            )}
            <button className="btn sm ghost" onClick={install.dismiss}>
              {t('pwa.later')}
            </button>
          </div>
        )}
        <p className="muted small reader-note">
          {where === 'server' ? t('card.readerServer') : where === 'browser' ? t('card.readerBrowser') : IN_CLAUDE_VIEWER ? t('card.readerViewer') : t('card.readerNone')}
          {STANDALONE && ` ${t('card.deviceOnly')}`}
          {!where && !IN_CLAUDE_VIEWER && (
            <>
              {' '}
              <Link to="/agent">{t('card.setKey')}</Link>
            </>
          )}
        </p>
        <section className="card">
          <div className="table-toolbar">
            <div className="tabs card-filters" role="group" aria-label={t('col.status')}>
              {(['all', 'open', 'saved', 'failed'] as Filter[]).map((k) => (
                <button key={k} className="tab" aria-pressed={filter === k} onClick={() => setFilter(k)}>
                  {t(`card.filter.${k}`)}
                  {c && <span className="count">{fmt.num(k === 'all' ? c.total : k === 'open' ? (open ?? 0) : c[k])}</span>}
                </button>
              ))}
            </div>
            <SearchInput value={search} onChange={setSearch} />
          </div>
          {list.data ? (
            list.data.rows.length ? (
              <>
                <ul className={`card-grid ${list.loading ? 'refetching' : ''}`}>
                  {list.data.rows.map((r) => (
                    <CardTile key={r.id} card={r} busy={reading.has(r.id) || r.status === 'reading'} onOpen={() => setOpenId(r.id)} />
                  ))}
                </ul>
                <Pager page={page} pageSize={PAGE_SIZE} total={list.data.total} onPage={setPage} />
              </>
            ) : (
              <div className="cards-empty">
                <IdCard aria-hidden />
                <p>{filter === 'all' && !q ? t('card.empty') : t('card.none')}</p>
                {filter === 'all' && !q && (
                  <button className="btn primary" onClick={openScan}>
                    <ScanLine aria-hidden />
                    {t('card.scan')}
                  </button>
                )}
              </div>
            )
          ) : list.error ? (
            <ErrorState onRetry={list.reload} />
          ) : (
            <Loading />
          )}
        </section>
      </div>
      {openId !== null && <CardModal id={openId} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function CardModal({ id, onClose }: { id: number; onClose: () => void }) {
  const { t } = useI18n();
  // A stable close for the dialog (it re-focuses when its callback changes).
  const [close] = useState(() => onClose);
  return (
    <Modal title={t('card.reviewTitle')} onClose={close} width={620}>
      <CardReview id={id} onClose={close} />
    </Modal>
  );
}

function CardTile({ card, busy, onOpen }: { card: CardRow; busy: boolean; onOpen: () => void }) {
  const { t, fmt } = useI18n();
  const f = card.fields;
  const name = card.lead_name ?? f?.name ?? f?.company ?? t('card.unnamed');
  const company = f?.company ?? card.account_name ?? '';
  const phone = f ? primaryPhone(f) : null;
  const wa = whatsappUrl(phone);
  const status = busy ? 'reading' : card.status;
  return (
    <li className="card-tile">
      <button type="button" className="card-tile-main" onClick={onOpen}>
        <CardPhoto photo={card.thumb ?? card.front} alt="" className="thumb" />
        <span className="card-tile-text">
          <span className="card-tile-name">{name}</span>
          {company && company !== name && <span className="card-tile-sub">{company}</span>}
          <span className="card-tile-meta">
            <span className={`pill status-${status}`}>{t(`card.status.${status}`)}</span>
            <span className="nowrap">{fmt.date(card.created_at.slice(0, 10))}</span>
            {card.source && <span className="truncate">· {card.source}</span>}
          </span>
        </span>
      </button>
      {card.status === 'saved' && phone && (
        <span className="card-tile-actions">
          {wa && (
            <a className="btn sm ghost icon" href={wa} target="joosons-whatsapp" aria-label={`WhatsApp: ${name}`}>
              <MessageCircle aria-hidden />
            </a>
          )}
          <a className="btn sm ghost icon" href={telUrl(phone)} aria-label={`${t('card.call')}: ${name}`}>
            <Phone aria-hidden />
          </a>
        </span>
      )}
    </li>
  );
}
