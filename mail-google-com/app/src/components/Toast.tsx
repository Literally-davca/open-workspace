import React from 'react';
import { X } from 'lucide-react';

export interface ToastData {
  id: number;
  message: string;
  undoLabel?: string;
  onUndo?: () => void;
}

interface ToastProps {
  toast: ToastData | null;
  onDismiss: () => void;
}

export const Toast: React.FC<ToastProps> = ({ toast, onDismiss }) => {
  if (!toast) return null;

  return (
    <div className="toast" role="status" aria-live="polite">
      <span style={{ flex: 1 }}>{toast.message}</span>
      {toast.onUndo && (
        <button
          type="button"
          className="toast-undo"
          onClick={() => {
            toast.onUndo?.();
            onDismiss();
          }}
        >
          {toast.undoLabel || 'Zpět'}
        </button>
      )}
      <button
        type="button"
        aria-label="Zavřít oznámení"
        onClick={onDismiss}
        style={{
          border: 'none',
          background: 'transparent',
          color: '#bdc1c6',
          padding: 2,
          display: 'inline-flex',
        }}
      >
        <X size={16} />
      </button>
    </div>
  );
};
