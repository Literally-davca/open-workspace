import React from 'react';

interface IconProps {
  size?: number;
  className?: string;
}

const WORKSPACE_LOGO_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32' fill='none'%3E%3Crect x='2' y='2' width='13' height='13' rx='3.5' fill='%231a73e8'/%3E%3Crect x='17' y='2' width='13' height='13' rx='3.5' fill='%23188038'/%3E%3Crect x='2' y='17' width='13' height='13' rx='3.5' fill='%23e37400'/%3E%3Crect x='17' y='17' width='13' height='13' rx='3.5' fill='%237627bb'/%3E%3C/svg%3E";

export const WorkspaceLogoIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <img
    src={WORKSPACE_LOGO_DATA_URI}
    alt="OpenWorkspace"
    width={size}
    height={size}
    className={className}
    style={{ display: 'block', flexShrink: 0 }}
  />
);

export const DocsIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <path d="M7 3h12l7 7v19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" fill="#1a73e8" />
    <path d="M19 3v7h7l-7-7Z" fill="#a8c7fa" />
    <rect x="9" y="14" width="14" height="2.2" rx="1.1" fill="#ffffff" />
    <rect x="9" y="18.5" width="14" height="2.2" rx="1.1" fill="#ffffff" />
    <rect x="9" y="23" width="9.5" height="2.2" rx="1.1" fill="#ffffff" />
  </svg>
);

export const SheetsIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <path d="M7 3h12l7 7v19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" fill="#188038" />
    <path d="M19 3v7h7l-7-7Z" fill="#a8dab5" />
    <rect x="9" y="14" width="14" height="11" rx="1.2" stroke="#ffffff" strokeWidth="1.8" />
    <line x1="9" y1="19.5" x2="23" y2="19.5" stroke="#ffffff" strokeWidth="1.6" />
    <line x1="15" y1="14" x2="15" y2="25" stroke="#ffffff" strokeWidth="1.6" />
  </svg>
);

export const SlidesIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <path d="M7 3h12l7 7v19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" fill="#e37400" />
    <path d="M19 3v7h7l-7-7Z" fill="#fdd663" />
    <rect x="9" y="14.5" width="14" height="10" rx="1.5" stroke="#ffffff" strokeWidth="2" />
    <rect x="12" y="17.5" width="8" height="4" rx="0.8" fill="#ffffff" />
  </svg>
);

export const FormsIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <path d="M7 3h12l7 7v19a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" fill="#7627bb" />
    <path d="M19 3v7h7l-7-7Z" fill="#d7aefb" />
    <circle cx="10.8" cy="15.5" r="1.4" fill="#ffffff" />
    <rect x="14" y="14.4" width="9" height="2.2" rx="1.1" fill="#ffffff" />
    <circle cx="10.8" cy="20" r="1.4" fill="#ffffff" />
    <rect x="14" y="18.9" width="9" height="2.2" rx="1.1" fill="#ffffff" />
    <circle cx="10.8" cy="24.5" r="1.4" fill="#ffffff" />
    <rect x="14" y="23.4" width="6.5" height="2.2" rx="1.1" fill="#ffffff" />
  </svg>
);

export const KeepIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <rect x="4" y="4" width="24" height="24" rx="5" fill="#f9ab00" />
    <path
      d="M16 9.5a5 5 0 0 0-2.6 9.27V21a1 1 0 0 0 1 1h3.2a1 1 0 0 0 1-1v-2.23A5 5 0 0 0 16 9.5Z"
      fill="#ffffff"
    />
    <rect x="13.8" y="23.2" width="4.4" height="1.7" rx="0.85" fill="#fef7e0" />
  </svg>
);

export const TasksIcon: React.FC<IconProps> = ({ size = 28, className }) => (
  <svg width={size} height={size} viewBox="0 0 32 32" fill="none" className={className} aria-hidden="true">
    <circle cx="16" cy="16" r="12" fill="#1a73e8" />
    <path
      d="M10.8 16.4l3.5 3.5 7.4-7.6"
      stroke="#ffffff"
      strokeWidth="2.7"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
);
