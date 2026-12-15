import React, { useEffect, useState } from 'react';
import { X, Download, Share2 } from 'lucide-react';
import { DriveItem } from '../../types/drive';
import { FileTypeIcon } from '../FileIcons';
import { getBlob } from '../../storage/blobStore';
import { formatBytes, formatFullDateCs, getKindLabel } from '../../utils/format';

interface FilePreviewModalProps {
  item: DriveItem;
  onClose: () => void;
  onDownload: (item: DriveItem) => void;
  onShare: (item: DriveItem) => void;
  onSaveText?: (id: string, nextText: string) => void;
}

export const FilePreviewModal: React.FC<FilePreviewModalProps> = ({
  item,
  onClose,
  onDownload,
  onShare,
  onSaveText,
}) => {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [textBody, setTextBody] = useState<string>(item.textContent ?? '');

  useEffect(() => {
    let active = true;
    let createdUrl: string | null = null;

    if (item.blobKey) {
      getBlob(item.blobKey).then(async (blob) => {
        if (!active || !blob) return;
        if (item.kind === 'code') {
          const txt = await blob.text();
          if (active) setTextBody(txt);
        } else {
          createdUrl = URL.createObjectURL(blob);
          setObjectUrl(createdUrl);
        }
      });
    }

    return () => {
      active = false;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [item.blobKey, item.kind]);

  return (
    <div className="od-modal-overlay" role="dialog" aria-modal="true" aria-label={`Náhled souboru ${item.name}`}>
      <div className="od-modal od-modal-lg">
        <div className="od-modal-head">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <FileTypeIcon kind={item.kind} size={20} />
            <h2 className="od-modal-title" style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {item.name}
            </h2>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexShrink: 0 }}>
            <button type="button" className="od-btn od-btn-secondary od-btn-sm" onClick={() => onShare(item)}>
              <Share2 size={14} />
              <span>Sdílet</span>
            </button>
            <button type="button" className="od-btn od-btn-primary od-btn-sm" onClick={() => onDownload(item)}>
              <Download size={14} />
              <span>Stáhnout</span>
            </button>
            <button type="button" className="od-icon-btn od-icon-btn-sm" onClick={onClose} aria-label="Zavřít náhled">
              <X size={19} />
            </button>
          </div>
        </div>

        <div className="od-modal-body" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center' }}>
          {item.kind === 'image' && objectUrl ? (
            <img
              src={objectUrl}
              alt={item.name}
              style={{ maxWidth: '100%', maxHeight: '65vh', borderRadius: 8, boxShadow: 'var(--od-shadow-menu)' }}
            />
          ) : item.kind === 'pdf' && objectUrl ? (
            <iframe
              src={objectUrl}
              title={item.name}
              style={{ width: '100%', height: '100%', border: '1px solid var(--od-border)', borderRadius: 8 }}
            />
          ) : item.kind === 'video' && objectUrl ? (
            <video src={objectUrl} controls style={{ maxWidth: '100%', maxHeight: '65vh', borderRadius: 8 }} />
          ) : item.kind === 'audio' && objectUrl ? (
            <div style={{ textAlign: 'center', width: '100%', maxWidth: 460 }}>
              <FileTypeIcon kind="audio" size={44} />
              <p style={{ fontWeight: 600 }}>{item.name}</p>
              <audio src={objectUrl} controls style={{ width: '100%' }} />
            </div>
          ) : item.kind === 'code' ? (
            <textarea
              value={textBody}
              onChange={(e) => {
                setTextBody(e.target.value);
                onSaveText?.(item.id, e.target.value);
              }}
              aria-label="Textový obsah souboru"
              style={{
                width: '100%',
                height: '100%',
                minHeight: 340,
                padding: 16,
                borderRadius: 8,
                border: '1px solid var(--od-border)',
                background: 'var(--od-surface-subtle)',
                fontFamily: 'var(--od-font-mono)',
                fontSize: 13,
                lineHeight: 1.55,
                resize: 'none',
              }}
            />
          ) : (
            <div className="od-empty">
              <div className="od-empty-icon">
                <FileTypeIcon kind={item.kind} size={28} />
              </div>
              <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--od-ink-primary)' }}>{item.name}</div>
              <div style={{ fontSize: 13 }}>
                {getKindLabel(item.kind)} · {formatBytes(item.size)} · Upraveno {formatFullDateCs(item.modifiedAt)}
              </div>
              <button
                type="button"
                className="od-btn od-btn-primary"
                style={{ marginTop: 10 }}
                onClick={() => onDownload(item)}
              >
                <Download size={15} />
                <span>Stáhnout soubor</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
