import { ChevronLeft, ChevronRight, Download, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';

export interface Photo {
  src: string;
  fileName?: string;
  sender: string;
  when: string;
}

/** Shows a photo over the whole page. Click the photo for its full size, or anywhere else to close. */
export function PhotoViewer({ photos, src, onShow, onClose }: { photos: Photo[]; src: string; onShow: (src: string) => void; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const [larger, setLarger] = useState(false);
  /** Where to look after zooming in, as a fraction of the photo. */
  const [zoom, setZoom] = useState<{ x: number; y: number } | null>(null);
  const at = photos.findIndex((p) => p.src === src);
  const photo = photos[at];

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    setFailed(false);
    setLarger(false);
    setZoom(null);
  }, [src]);
  useLayoutEffect(() => {
    if (!zoom) return;
    const box = stage.current!;
    box.scrollLeft = zoom.x * box.scrollWidth - box.clientWidth / 2;
    box.scrollTop = zoom.y * box.scrollHeight - box.clientHeight / 2;
  }, [zoom]);

  const measure = () => {
    const img = image.current;
    if (img && !zoom) setLarger(img.naturalWidth > img.clientWidth + 1);
  };
  const toggleZoom = (e: MouseEvent) => {
    if (zoom) return setZoom(null);
    const box = image.current!.getBoundingClientRect();
    if (larger) setZoom({ x: (e.clientX - box.left) / box.width, y: (e.clientY - box.top) / box.height });
  };
  const step = (by: number) => photos[at + by] && onShow(photos[at + by].src);

  const latestStep = useRef(step);
  latestStep.current = step;
  // On the window, since focus leaves the dialog when the button just clicked goes away.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft') latestStep.current(-1);
      else if (e.key === 'ArrowRight') latestStep.current(1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  if (!photo) return null;
  return (
    <dialog
      ref={dialog}
      className="photo-viewer"
      aria-label="Photo"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <b>{photo.sender}</b>
        <span>{photo.when}</span>
        {photos.length > 1 && (
          <span>
            {at + 1} of {photos.length}
          </span>
        )}
        <a href={photo.src} download={photo.fileName || ''} title="Download" aria-label="Download">
          <Download size={18} />
        </a>
        <button type="button" title="Close" aria-label="Close" autoFocus onClick={onClose}>
          <X size={20} />
        </button>
      </header>
      <div ref={stage} className={'photo-stage' + (zoom ? ' zoomed' : '')} onClick={(e) => e.target !== image.current && onClose()}>
        {failed ? (
          <p>This photo couldn't be loaded.</p>
        ) : (
          <img
            key={photo.src}
            ref={image}
            src={photo.src}
            alt={photo.fileName || 'Photo from ' + photo.sender}
            style={{ cursor: zoom ? 'zoom-out' : larger ? 'zoom-in' : 'default' }}
            onLoad={measure}
            onPointerEnter={measure}
            onError={() => setFailed(true)}
            onClick={toggleZoom}
          />
        )}
      </div>
      {at > 0 && (
        <button type="button" className="photo-step prev" title="Previous photo" aria-label="Previous photo" onClick={() => step(-1)}>
          <ChevronLeft size={24} />
        </button>
      )}
      {at < photos.length - 1 && (
        <button type="button" className="photo-step next" title="Next photo" aria-label="Next photo" onClick={() => step(1)}>
          <ChevronRight size={24} />
        </button>
      )}
    </dialog>
  );
}
