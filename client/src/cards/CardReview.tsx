// Reviewing a scanned card: the photo next to what Claude read, every field
// editable, where it goes (business, category, size, region, salesperson), a
// warning for people already in the list, then save as a lead (or complete the
// existing one). After saving: WhatsApp, call, e-mail or add to contacts.

import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AlertTriangle, CheckCircle2, Contact, Mail, MessageCircle, Phone, Plus, RefreshCcw, ScanLine, Sparkles, Trash2, UserRoundPlus, X } from 'lucide-react';
import { CHANNELS, REGIONS, SEGMENTS, type Channel, type Region, type Segment } from '../../../shared/constants.ts';
import { EMPTY_FIELDS, PHONE_KINDS, normalizeCardFields, primaryPhone, type CardFields, type PhoneKind } from '../../../shared/cards.ts';
import { regionOf } from '../../../shared/regions.ts';
import type { CardDetail, CardSaveResult, CardSummary } from '../../../shared/types.ts';
import type { WaSettings } from '../../../shared/whatsapp.ts';
import { api } from '../lib/api.ts';
import { useI18n } from '../lib/i18n.tsx';
import { errorMessage } from '../lib/errors.ts';
import { CAN_DOWNLOAD } from '../lib/env.ts';
import { useConfirm, useMeta, useToast } from '../lib/app-context.tsx';
import { Loading } from '../components/ui.tsx';
import { BusinessSelect, CategorySelect } from '../components/categories.tsx';
import { CardPhoto } from './CardPhoto.tsx';
import { forgetPhotos } from './photos.ts';
import { cardsChanged, readCardNow, readerWhere, useReading } from './reader.ts';
import { downloadVCards, mailUrl, telUrl, whatsappUrl } from './share.ts';

interface Placement {
  business: string;
  industry: string;
  segment: Segment;
  region: Region;
  channel: Channel;
  owner: string;
  source: string;
  /** '' = new lead, else the id of the lead to complete. */
  target: string;
}

export function CardReview({ id, onClose, onAnother }: { id: number; onClose: () => void; onAnother?: () => void }) {
  const { t } = useI18n();
  const toast = useToast();
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [summary, setSummary] = useState<CardSummary | undefined>();
  const [saved, setSaved] = useState<CardSaveResult | null>(null);
  const reading = useReading();
  const started = useRef(false);

  const reload = useCallback(async () => {
    try {
      setDetail(await api.get<CardDetail>(`/cards/${id}`));
    } catch (e) {
      toast(errorMessage(e, t), 'bad');
    }
  }, [id, t, toast]);

  useEffect(() => {
    void reload();
    void api.get<CardSummary>('/cards/summary').then(setSummary, () => {});
  }, [reload]);

  const read = useCallback(async () => {
    if (!detail) return;
    try {
      await readCardNow(detail.card, summary);
    } catch (e) {
      const m = (e as Error).message;
      toast(m === 'no_reader' ? t('card.noReader') : m === 'photo_missing' ? t('card.photoElsewhere') : errorMessage(e, t), 'bad');
    }
    await reload();
  }, [detail, summary, reload, t, toast]);

  // A new card is read as soon as it opens (once).
  useEffect(() => {
    if (!detail || !summary || started.current || detail.card.status !== 'new' || !readerWhere(summary)) return;
    started.current = true;
    void read();
  }, [detail, summary, read]);

  if (saved && detail) return <SavedView detail={detail} result={saved} onClose={onClose} onAnother={onAnother} />;
  if (!detail) return <Loading />;
  const card = detail.card;
  const busy = reading.has(card.id) || card.status === 'reading';
  return (
    <div className="card-review">
      <div className="card-review-photos">
        <CardPhoto photo={card.front ?? card.thumb} alt={t('card.front')} className="big" />
        {card.back && <CardPhoto photo={card.back} alt={t('card.back')} className="big" />}
      </div>
      {busy ? (
        <div className="scan-batch" role="status">
          <div className="spinner" aria-hidden />
          <p>{t('card.reading')}</p>
        </div>
      ) : (
        <ReviewForm key={`${card.id}-${card.read_at ?? ''}-${card.status}`} detail={detail} summary={summary} onRead={read} onSaved={setSaved} onClose={onClose} onAnother={onAnother} />
      )}
    </div>
  );
}

function ReviewForm({
  detail,
  summary,
  onRead,
  onSaved,
  onClose,
  onAnother,
}: {
  detail: CardDetail;
  summary: CardSummary | undefined;
  onRead: () => void;
  onSaved: (r: CardSaveResult) => void;
  onClose: () => void;
  onAnother?: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const confirm = useConfirm();
  const { businesses, multiBusiness, category, categoriesFor, activeReps } = useMeta();
  const card = detail.card;
  const [f, setF] = useState<CardFields>(() => card.fields ?? { ...EMPTY_FIELDS, phones: [], emails: [] });
  const [more, setMore] = useState(() => !!(card.fields && (card.fields.facebook || card.fields.instagram || card.fields.linkedin || card.fields.tiktok)));
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const firstBusiness = businesses.find((b) => b.active)?.id;
  const suggested = card.category && category(card.category)?.active ? card.category : null;
  const startBusiness = (suggested && category(suggested)?.business_id) || firstBusiness;
  const strong = detail.matches.find((m) => m.reason !== 'company');
  const [p, setP] = useState<Placement>(() => ({
    business: startBusiness ? String(startBusiness) : '',
    industry: suggested ?? categoriesFor(startBusiness)[0]?.key ?? 'other',
    segment: 'smb',
    region: regionOf(card.fields?.state ?? card.fields?.city ?? undefined, card.fields?.address ?? undefined),
    channel: 'events',
    owner: '',
    source: card.source ?? '',
    target: strong ? String(strong.lead_id) : '',
  }));
  const set = <K extends keyof CardFields>(k: K, v: CardFields[K]) => setF((x) => ({ ...x, [k]: v }));
  const setPl = <K extends keyof Placement>(k: K, v: Placement[K]) => setP((x) => ({ ...x, [k]: v }));
  const canRead = !!readerWhere(summary);

  const save = async (another: boolean) => {
    setBusy(true);
    setErrors({});
    try {
      const fields = normalizeCardFields(f);
      const res = await api.post<CardSaveResult>(`/cards/${card.id}/save`, {
        fields,
        industry: p.industry,
        business_id: p.business ? Number(p.business) : null,
        segment: p.segment,
        region: p.region,
        channel: p.channel,
        owner_id: p.owner ? Number(p.owner) : null,
        source: p.source.trim() || null,
        lead_id: p.target ? Number(p.target) : null,
      });
      cardsChanged();
      toast(res.created ? t('card.savedNew') : t('card.savedExisting'));
      if (another && onAnother) onAnother();
      else onSaved(res);
    } catch (e) {
      const fields = (e as { fields?: Record<string, string> }).fields ?? {};
      setErrors(fields);
      toast(fields.name ? t('card.needName') : errorMessage(e, t), 'bad');
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!(await confirm({ message: t('card.deleteConfirm'), confirmLabel: t('common.delete'), danger: true }))) return;
    try {
      await api.del(`/cards/${card.id}`);
      await forgetPhotos([card.front, card.back, card.thumb]);
      cardsChanged();
      toast(t('common.deleted'));
      onClose();
    } catch (e) {
      toast(errorMessage(e, t), 'bad');
    }
  };

  const text = (k: keyof CardFields, label: string, o: { type?: string; inputMode?: 'text' | 'email' | 'tel' | 'url'; full?: boolean; area?: boolean } = {}) => (
    <label className={`field ${o.full ? 'full' : ''}`}>
      <span className="field-label">{label}</span>
      {o.area ? (
        <textarea className="input" rows={2} value={(f[k] as string | null) ?? ''} onChange={(e) => set(k, (e.target.value || null) as never)} />
      ) : (
        <input className="input" type={o.type ?? 'text'} inputMode={o.inputMode} value={(f[k] as string | null) ?? ''} onChange={(e) => set(k, (e.target.value || null) as never)} />
      )}
      {errors[k] && <span className="err">{t(`common.${errors[k]}`)}</span>}
    </label>
  );

  const conf = card.confidence;
  return (
    <div className="review-form">
      {card.status === 'failed' && (
        <div className="notice bad" role="alert">
          <AlertTriangle aria-hidden />
          <div>
            <strong>{t('card.failed')}</strong>
            {card.error && <div className="small">{card.error}</div>}
          </div>
          {canRead && (
            <button type="button" className="btn sm" onClick={onRead}>
              <RefreshCcw aria-hidden />
              {t('card.readAgain')}
            </button>
          )}
        </div>
      )}
      {card.status === 'new' && !canRead && (
        <div className="notice" role="note">
          <Sparkles aria-hidden />
          <div>
            {t('card.noReader')} <Link to="/agent">{t('card.noReaderLink')}</Link>
          </div>
        </div>
      )}
      {card.is_card === 0 && (
        <div className="notice warn" role="alert">
          <AlertTriangle aria-hidden />
          <div>{t('card.notACard')}</div>
        </div>
      )}
      {conf && card.status === 'read' && (
        <p className={`conf conf-${conf}`}>
          <Sparkles aria-hidden />
          {t(`card.conf.${conf}`)}
          {canRead && (
            <button type="button" className="link-btn" onClick={onRead}>
              {t('card.readAgain')}
            </button>
          )}
        </p>
      )}

      {detail.matches.length > 0 && (
        <fieldset className="matches">
          <legend>{t('card.matchesTitle')}</legend>
          {detail.matches.map((m) => (
            <label key={m.lead_id} className="match-row">
              <input type="radio" name={`target-${card.id}`} checked={p.target === String(m.lead_id)} onChange={() => setPl('target', String(m.lead_id))} />
              <span>
                <strong>{m.name}</strong> · {m.company}
                <span className="muted small"> · {[m.phone, m.email].filter(Boolean).join(' · ')} · {t(`card.match.${m.reason}`)}</span>
              </span>
            </label>
          ))}
          <label className="match-row">
            <input type="radio" name={`target-${card.id}`} checked={p.target === ''} onChange={() => setPl('target', '')} />
            <span>
              <strong>{t('card.newLead')}</strong>
            </span>
          </label>
          {p.target && <p className="muted small">{t('card.completeHelp')}</p>}
        </fieldset>
      )}

      <div className="form-grid">
        {text('name', t('card.f.name'))}
        {text('title', t('card.f.title'))}
        {text('company', t('card.f.company'))}
        {text('legal_name', t('card.f.legalName'))}

        <div className="field full">
          <span className="field-label">{t('card.f.phones')}</span>
          {f.phones.map((ph, i) => (
            <div className="multi-row" key={i}>
              <input
                className="input"
                type="tel"
                inputMode="tel"
                value={ph.number}
                aria-label={`${t('card.f.phones')} ${i + 1}`}
                onChange={(e) => set('phones', f.phones.map((x, j) => (j === i ? { ...x, number: e.target.value } : x)))}
              />
              <select className="select" value={ph.kind} aria-label={t('card.f.kind')} onChange={(e) => set('phones', f.phones.map((x, j) => (j === i ? { ...x, kind: e.target.value as PhoneKind } : x)))}>
                {PHONE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`card.kind.${k}`)}
                  </option>
                ))}
              </select>
              <button type="button" className="btn sm ghost icon" aria-label={t('common.delete')} onClick={() => set('phones', f.phones.filter((_, j) => j !== i))}>
                <X aria-hidden />
              </button>
            </div>
          ))}
          <button type="button" className="btn sm ghost add-row" onClick={() => set('phones', [...f.phones, { number: '', kind: f.phones.length ? 'office' : 'mobile' }])}>
            <Plus aria-hidden />
            {t('card.addPhone')}
          </button>
        </div>

        <div className="field full">
          <span className="field-label">{t('card.f.emails')}</span>
          {f.emails.map((em, i) => (
            <div className="multi-row" key={i}>
              <input className="input" type="email" inputMode="email" value={em} aria-label={`${t('card.f.emails')} ${i + 1}`} onChange={(e) => set('emails', f.emails.map((x, j) => (j === i ? e.target.value : x)))} />
              <button type="button" className="btn sm ghost icon" aria-label={t('common.delete')} onClick={() => set('emails', f.emails.filter((_, j) => j !== i))}>
                <X aria-hidden />
              </button>
            </div>
          ))}
          <button type="button" className="btn sm ghost add-row" onClick={() => set('emails', [...f.emails, ''])}>
            <Plus aria-hidden />
            {t('card.addEmail')}
          </button>
        </div>

        {text('website', t('card.f.website'), { inputMode: 'url' })}
        {text('address', t('card.f.address'), { full: true, area: true })}
        {text('city', t('card.f.city'))}
        {text('state', t('card.f.state'))}
        {text('postcode', t('card.f.postcode'), { inputMode: 'text' })}
        {text('country', t('card.f.country'))}
        {more ? (
          <>
            {text('facebook', 'Facebook')}
            {text('instagram', 'Instagram')}
            {text('linkedin', 'LinkedIn')}
            {text('tiktok', 'TikTok')}
          </>
        ) : (
          <div className="field full">
            <button type="button" className="link-btn" onClick={() => setMore(true)}>
              {t('card.moreFields')}
            </button>
          </div>
        )}
        {text('other', t('card.f.other'), { full: true, area: true })}
      </div>

      <h3 className="review-sub">{t('card.saveAs')}</h3>
      <div className="form-grid">
        {multiBusiness && (
          <label className="field">
            <span className="field-label">{t('cat.business')}</span>
            <BusinessSelect
              value={p.business}
              onChange={(b) => {
                setPl('business', b);
                if (!categoriesFor(Number(b)).some((c) => c.key === p.industry)) setPl('industry', categoriesFor(Number(b))[0]?.key ?? 'other');
              }}
            />
          </label>
        )}
        <label className="field">
          <span className="field-label">
            {t('field.industry')}
            {suggested && p.industry === suggested && <span className="ai-hint"> · {t('card.aiSuggested')}</span>}
          </span>
          <CategorySelect
            value={p.industry}
            businessId={multiBusiness ? Number(p.business) || null : null}
            onChange={(k) => {
              setPl('industry', k);
              const b = category(k)?.business_id;
              if (b) setPl('business', String(b));
            }}
          />
        </label>
        <label className="field">
          <span className="field-label">{t('field.segment')}</span>
          <select className="select" value={p.segment} onChange={(e) => setPl('segment', e.target.value as Segment)}>
            {SEGMENTS.map((s) => (
              <option key={s} value={s}>
                {t(`segment.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t('field.region')}</span>
          <select className="select" value={p.region} onChange={(e) => setPl('region', e.target.value as Region)}>
            {REGIONS.map((r) => (
              <option key={r} value={r}>
                {t(`region.${r}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t('field.sdr')}</span>
          <select className="select" value={p.owner} onChange={(e) => setPl('owner', e.target.value)}>
            <option value="">{t('field.none')}</option>
            {activeReps.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span className="field-label">{t('field.channel')}</span>
          <select className="select" value={p.channel} onChange={(e) => setPl('channel', e.target.value as Channel)}>
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {t(`channel.${c}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="field full">
          <span className="field-label">{t('card.source')}</span>
          <input className="input" value={p.source} onChange={(e) => setPl('source', e.target.value)} placeholder={t('card.sourcePlaceholder')} maxLength={120} />
        </label>
      </div>

      <div className="review-actions">
        <button type="button" className="btn ghost danger-text" onClick={remove} disabled={busy}>
          <Trash2 aria-hidden />
          {t('card.delete')}
        </button>
        <span className="spacer" />
        {onAnother && (
          <button type="button" className="btn" onClick={() => void save(true)} disabled={busy}>
            <ScanLine aria-hidden />
            {t('card.saveAndScan')}
          </button>
        )}
        <button type="button" className="btn primary" onClick={() => void save(false)} disabled={busy}>
          <UserRoundPlus aria-hidden />
          {p.target ? t('card.saveExisting') : t('card.save')}
        </button>
      </div>
    </div>
  );
}

function SavedView({ detail, result, onClose, onAnother }: { detail: CardDetail; result: CardSaveResult; onClose: () => void; onAnother?: () => void }) {
  const { t, lang } = useI18n();
  const navigate = useNavigate();
  const f = result.card.fields ?? detail.card.fields ?? { ...EMPTY_FIELDS, phones: [], emails: [] };
  const phone = primaryPhone(f);
  const wa = whatsappUrl(phone);
  const email = f.emails[0];
  const [sender, setSender] = useState<WaSettings | null>(null);
  useEffect(() => {
    void api.get<WaSettings>('/wa/settings').then(setSender, () => setSender(null));
  }, []);
  const go = (to: string) => {
    onClose();
    navigate(to);
  };
  return (
    <div className="saved-view">
      <CheckCircle2 className="saved-icon" aria-hidden />
      <h3>{result.created ? t('card.savedNew') : t('card.savedExisting')}</h3>
      <p className="muted">{[f.name, f.company].filter(Boolean).join(' · ')}</p>
      <div className="saved-actions">
        {phone && wa && (
          <button type="button" className="action-tile wa" onClick={() => go(`/whatsapp?lead=${result.lead_id}`)}>
            <MessageCircle aria-hidden />
            WhatsApp
          </button>
        )}
        {phone && (
          <a className="action-tile" href={telUrl(phone)}>
            <Phone aria-hidden />
            {t('card.call')}
          </a>
        )}
        {email && (
          <a
            className="action-tile"
            href={mailUrl({ to: email, name: f.name, source: result.card.source, senderName: sender?.myName ?? '', senderCompany: sender?.company ?? '', lang })}
          >
            <Mail aria-hidden />
            {t('card.email')}
          </a>
        )}
        {CAN_DOWNLOAD && (
          <button type="button" className="action-tile" onClick={() => downloadVCards([{ fields: f, note: result.card.source }])}>
            <Contact aria-hidden />
            {t('card.addContact')}
          </button>
        )}
      </div>
      <div className="saved-links">
        <button type="button" className="btn" onClick={() => go(`/accounts/${result.account_id}`)}>
          {t('card.openAccount')}
        </button>
        {onAnother && (
          <button type="button" className="btn primary" onClick={onAnother}>
            <ScanLine aria-hidden />
            {t('card.scanAnother')}
          </button>
        )}
      </div>
    </div>
  );
}
