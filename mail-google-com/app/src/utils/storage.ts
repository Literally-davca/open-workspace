import { EmailThread, WorkspaceState } from '../types';

const STORAGE_KEY = 'openmail_workspace_v1';

export function loadWorkspaceState(fallback: WorkspaceState): WorkspaceState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<WorkspaceState>;
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.threads) || !Array.isArray(parsed.workspaces)) {
      return fallback;
    }
    return {
      ...fallback,
      ...parsed,
      settings: {
        ...fallback.settings,
        ...(parsed.settings || {}),
      },
    };
  } catch {
    return fallback;
  }
}

export function saveWorkspaceState(state: WorkspaceState): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // Ignore quota errors in restricted storage environments
  }
}

export function clearWorkspaceState(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Ignore
  }
}

export function downloadFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function exportThreadAsEml(thread: EmailThread): void {
  const latest = thread.messages[thread.messages.length - 1];
  if (!latest) return;

  const emlLines = [
    `From: "${latest.senderName}" <${latest.senderEmail}>`,
    `To: ${latest.to.join(', ')}`,
    ...(latest.cc && latest.cc.length > 0 ? [`Cc: ${latest.cc.join(', ')}`] : []),
    `Subject: ${thread.subject}`,
    `Date: ${new Date(latest.timestamp).toUTCString()}`,
    `MIME-Version: 1.0`,
    `Content-Type: text/plain; charset="UTF-8"`,
    '',
    thread.messages
      .map(
        (m, idx) =>
          `${idx > 0 ? '\n--- Předchozí zpráva ---\n' : ''}Od: ${m.senderName} <${m.senderEmail}>\nDatum: ${m.timestamp}\n\n${m.body}`
      )
      .join('\n'),
  ];

  const safeName = thread.subject
    .toLowerCase()
    .replace(/[^a-z0-9]+/gi, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 48);

  downloadFile(`${safeName || 'zprava'}.eml`, emlLines.join('\r\n'), 'message/rfc822;charset=utf-8');
}

export function getInitials(name: string): string {
  const clean = name.trim();
  if (!clean) return '?';
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0] || ''}${parts[parts.length - 1][0] || ''}`.toUpperCase();
}
