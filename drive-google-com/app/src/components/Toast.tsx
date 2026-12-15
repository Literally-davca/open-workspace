import React from 'react';
import { ToastMessage } from '../types/drive';

interface ToastStackProps {
  toasts: ToastMessage[];
  onDismiss: (id: string) => void;
}

export const ToastStack: React.FC<ToastStackProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;
  return (
    <div className="od-toast-stack" role="status" aria-live="polite">
      {toasts.map((toast) => (
        <div key={toast.id} className="od-toast">
          <span>{toast.text}</span>
          {toast.onUndo && (
            <button
              type="button"
              className="od-toast-undo"
              onClick={() => {
                toast.onUndo?.();
                onDismiss(toast.id);
              }}
            >
              {toast.undoLabel ?? 'Zpět'}
            </button>
          )}
        </div>
      ))}
    </div>
  );
};
