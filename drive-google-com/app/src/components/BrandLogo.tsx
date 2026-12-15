import React from 'react';

const LOGO_SVG_DATA_URI =
  "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='32' height='32' viewBox='0 0 32 32' fill='none'%3E%3Crect width='32' height='32' rx='9' fill='%231a73e8'/%3E%3Cpath d='M7 11.5A2.5 2.5 0 0 1 9.5 9h4.6l2 2.2H22.5A2.5 2.5 0 0 1 25 13.7v7.8a2.5 2.5 0 0 1-2.5 2.5h-13A2.5 2.5 0 0 1 7 21.5v-10Z' fill='%23ffffff' fill-opacity='0.95'/%3E%3Cpath d='M11.5 17.5h9M11.5 20.5h5.5' stroke='%231a73e8' stroke-width='1.9' stroke-linecap='round'/%3E%3C/svg%3E";

export const BrandLogo: React.FC<{ size?: number }> = ({ size = 30 }) => (
  <img
    src={LOGO_SVG_DATA_URI}
    alt="OpenDrive"
    width={size}
    height={size}
    style={{ flexShrink: 0, display: 'block', borderRadius: 8 }}
  />
);
