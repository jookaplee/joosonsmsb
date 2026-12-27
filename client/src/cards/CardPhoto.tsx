import { ImageOff } from 'lucide-react';
import { usePhotoUrl } from './photos.ts';
import { useI18n } from '../lib/i18n.tsx';

/** A card photo from the server or this device, with a placeholder when it is elsewhere. */
export function CardPhoto({ photo, alt, className, onClick }: { photo: string | null | undefined; alt: string; className?: string; onClick?: () => void }) {
  const { t } = useI18n();
  const url = usePhotoUrl(photo);
  if (url === 'missing') {
    return (
      <div className={`card-photo missing ${className ?? ''}`} title={t('card.photoElsewhere')}>
        <ImageOff aria-hidden />
      </div>
    );
  }
  if (!url) return <div className={`card-photo loading ${className ?? ''}`} aria-hidden />;
  const img = <img src={url} alt={alt} className={`card-photo ${className ?? ''}`} loading="lazy" decoding="async" />;
  return onClick ? (
    <button type="button" className="card-photo-btn" onClick={onClick} aria-label={alt}>
      {img}
    </button>
  ) : (
    img
  );
}
