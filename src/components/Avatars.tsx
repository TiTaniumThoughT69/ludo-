import React from 'react';

const AVATAR_STYLES = [
  { bg: 'from-amber-200 to-amber-500', shirt: '#1d4ed8', hair: '#eab308', glasses: true },
  { bg: 'from-rose-200 to-rose-500', shirt: '#be123c', hair: '#1e293b', glasses: false },
  { bg: 'from-emerald-200 to-emerald-500', shirt: '#047857', hair: '#78350f', glasses: true },
  { bg: 'from-sky-200 to-sky-500', shirt: '#0369a1', hair: '#0f172a', glasses: false },
  { bg: 'from-purple-200 to-purple-500', shirt: '#6d28d9', hair: '#f59e0b', glasses: false },
];

export const PlayerAvatar: React.FC<{
  avatarId: number;
  size?: number;
  className?: string;
}> = ({ avatarId, size = 48, className = '' }) => {
  const style = AVATAR_STYLES[Math.abs(avatarId) % AVATAR_STYLES.length];
  return (
    <div
      style={{ width: size, height: size }}
      className={`rounded-full bg-gradient-to-b ${style.bg} flex items-center justify-center overflow-hidden border-2 border-amber-300 shadow-md shrink-0 ${className}`}
    >
      <svg viewBox="0 0 64 64" className="w-full h-full">
        {/* Shoulders */}
        <path d="M10 64 C12 48 52 48 54 64 Z" fill={style.shirt} />
        {/* Neck & Face */}
        <circle cx="32" cy="30" r="15" fill="#fbd3b6" />
        {/* Hair */}
        <path
          d="M16 28 C16 14 48 14 48 28 C44 21 20 21 16 28 Z"
          fill={style.hair}
        />
        {/* Eyes / Glasses */}
        {style.glasses ? (
          <g>
            <rect x="20" y="26" width="10" height="7" rx="2" fill="#451a03" opacity="0.85" />
            <rect x="34" y="26" width="10" height="7" rx="2" fill="#451a03" opacity="0.85" />
            <line x1="30" y1="29" x2="34" y2="29" stroke="#451a03" strokeWidth="2" />
          </g>
        ) : (
          <g fill="#1e293b">
            <circle cx="26" cy="29" r="2" />
            <circle cx="38" cy="29" r="2" />
          </g>
        )}
        {/* Smile */}
        <path
          d="M27 36 Q32 40 37 36"
          fill="none"
          stroke="#9a3412"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
    </div>
  );
};
