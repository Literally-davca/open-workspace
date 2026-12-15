import React from 'react';
import {
  Folder,
  FileText,
  Table2,
  Presentation,
  FileCode2,
  Image as ImageIcon,
  FileAudio,
  FileVideo,
  File,
  StickyNote,
  FileSpreadsheet,
} from 'lucide-react';
import { ItemKind } from '../types/drive';

interface FileIconProps {
  kind: ItemKind;
  folderColor?: string;
  size?: number;
}

export const FileTypeIcon: React.FC<FileIconProps> = ({ kind, folderColor, size = 20 }) => {
  switch (kind) {
    case 'folder':
      return (
        <Folder
          size={size}
          fill={folderColor || '#5f6368'}
          color={folderColor || '#5f6368'}
          style={{ flexShrink: 0 }}
        />
      );
    case 'doc':
      return <FileText size={size} color="var(--od-doc)" style={{ flexShrink: 0 }} />;
    case 'sheet':
      return <FileSpreadsheet size={size} color="var(--od-sheet)" style={{ flexShrink: 0 }} />;
    case 'slide':
      return <Presentation size={size} color="var(--od-slide)" style={{ flexShrink: 0 }} />;
    case 'note':
      return <StickyNote size={size} color="var(--od-note)" style={{ flexShrink: 0 }} />;
    case 'pdf':
      return <FileText size={size} color="var(--od-pdf)" style={{ flexShrink: 0 }} />;
    case 'image':
      return <ImageIcon size={size} color="var(--od-media)" style={{ flexShrink: 0 }} />;
    case 'code':
      return <FileCode2 size={size} color="var(--od-code)" style={{ flexShrink: 0 }} />;
    case 'audio':
      return <FileAudio size={size} color="var(--od-note)" style={{ flexShrink: 0 }} />;
    case 'video':
      return <FileVideo size={size} color="var(--od-media)" style={{ flexShrink: 0 }} />;
    default:
      return <File size={size} color="var(--od-ink-secondary)" style={{ flexShrink: 0 }} />;
  }
};

export const SheetBadgeIcon: React.FC<{ size?: number }> = ({ size = 18 }) => (
  <Table2 size={size} color="var(--od-sheet)" style={{ flexShrink: 0 }} />
);
