import { FolderOpen, RefreshCw, Sparkles, Terminal, ShieldCheck } from 'lucide-react';
import { BrowserFSAdapter } from '../lib/storage/browserAdapter';

interface VaultPickerProps {
  savedVaultName: string | null;
  error: string | null;
  busy: boolean;
  onReconnectSaved: () => void;
  onChooseLocalFolder: () => void;
  onOpenDemo: () => void;
  onClose?: () => void;
}

export function VaultPicker({
  savedVaultName,
  error,
  busy,
  onReconnectSaved,
  onChooseLocalFolder,
  onOpenDemo,
  onClose,
}: VaultPickerProps) {
  const fsSupported = BrowserFSAdapter.isSupported();

  return (
    <div className={onClose ? 'modal-backdrop' : 'welcome-screen'}>
      <div className="welcome-card">
        <div className="welcome-header">
          <div className="brand-mark">
            <svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true">
              <rect width="32" height="32" rx="8" fill="currentColor" opacity="0.14" />
              <path
                d="M9 22c0-7.5 5.5-13 14-13 0 8.5-5.5 14-13 14-.3 0-.7 0-1-.1z"
                fill="currentColor"
              />
              <path
                d="M9 22l9-9"
                stroke="var(--bg-surface)"
                strokeWidth="1.8"
                strokeLinecap="round"
              />
            </svg>
          </div>
          <div>
            <h1>Leaf Web</h1>
            <p className="welcome-subtitle">
              Local-first Obsidian reader for notes, Clippings, and Bases.
            </p>
          </div>
          {onClose && (
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              ×
            </button>
          )}
        </div>

        {error && <div className="alert-error">{error}</div>}

        <div className="welcome-actions">
          {savedVaultName && fsSupported && (
            <button
              className="btn btn-primary btn-lg"
              onClick={onReconnectSaved}
              disabled={busy}
            >
              <RefreshCw size={18} />
              <span>Reconnect “{savedVaultName}”</span>
            </button>
          )}

          <button
            className={`btn btn-lg ${savedVaultName ? 'btn-secondary' : 'btn-primary'}`}
            onClick={onChooseLocalFolder}
            disabled={busy || !fsSupported}
          >
            <FolderOpen size={18} />
            <span>Choose Local Vault Folder</span>
          </button>

          {!fsSupported && (
            <p className="hint-text">
              Your browser does not support the File System Access API. Use Chrome, Edge, or Brave
              for direct folder access — or run Leaf Web in local Server Mode below.
            </p>
          )}

          <button className="btn btn-ghost btn-lg" onClick={onOpenDemo} disabled={busy}>
            <Sparkles size={18} />
            <span>Try Demo Vault</span>
          </button>
        </div>

        <div className="welcome-footer">
          <div className="privacy-note">
            <ShieldCheck size={15} />
            <span>
              <strong>100% local & private.</strong> Your notes never leave your computer — files
              are read directly from disk in your browser.
            </span>
          </div>
          <div className="cli-note">
            <Terminal size={14} />
            <code>node server.mjs --vault /path/to/your/vault</code>
          </div>
        </div>
      </div>
    </div>
  );
}
