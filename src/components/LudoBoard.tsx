import React from 'react';
import { Globe, Star } from 'lucide-react';
import { PlayerColor } from '../types';
import { getTokenCoord, HOME_COLUMN, MAIN_TRACK, STAR_GLOBAL_INDICES, START_INDEX } from '../utils/ludoEngine';

interface LudoBoardProps {
  tokens: Record<PlayerColor, number[]>;
  activeColors: PlayerColor[];
  currentTurn: PlayerColor;
  movableTokens: number[];
  onTokenClick: (color: PlayerColor, tokenIdx: number) => void;
}

const COLOR_THEME: Record<
  PlayerColor,
  { yardBg: string; ring: string; tokenFill: string; tokenStroke: string; cellBg: string }
> = {
  green: {
    yardBg: '#16a34a',
    ring: '#15803d',
    tokenFill: '#22c55e',
    tokenStroke: '#14532d',
    cellBg: '#16a34a',
  },
  yellow: {
    yardBg: '#eab308',
    ring: '#a16207',
    tokenFill: '#facc15',
    tokenStroke: '#713f12',
    cellBg: '#eab308',
  },
  red: {
    yardBg: '#dc2626',
    ring: '#991b1b',
    tokenFill: '#ef4444',
    tokenStroke: '#7f1d1d',
    cellBg: '#dc2626',
  },
  blue: {
    yardBg: '#2563eb',
    ring: '#1e40af',
    tokenFill: '#3b82f6',
    tokenStroke: '#1e3a8a',
    cellBg: '#2563eb',
  },
};

export const LudoBoard: React.FC<LudoBoardProps> = ({
  tokens,
  activeColors,
  currentTurn,
  movableTokens,
  onTokenClick,
}) => {
  // Determine cell background for any (r, c)
  const getCellStyle = (r: number, c: number) => {
    // Yards 6x6
    if (r < 6 && c < 6) return 'bg-[#1ea849]';
    if (r < 6 && c > 8) return 'bg-[#efc11a]';
    if (r > 8 && c < 6) return 'bg-[#e33229]';
    if (r > 8 && c > 8) return 'bg-[#2585e8]';

    // Center 3x3 handled via overlay SVG
    if (r >= 6 && r <= 8 && c >= 6 && c <= 8) return 'bg-transparent';

    // Home columns (inline color applied via getCellInlineBg)
    for (const color of ['green', 'yellow', 'red', 'blue'] as PlayerColor[]) {
      if (HOME_COLUMN[color].some((p) => p.row === r && p.col === c)) {
        return '';
      }
    }

    // Start squares (inline color applied via getCellInlineBg)
    for (const color of ['green', 'yellow', 'red', 'blue'] as PlayerColor[]) {
      const startCoord = MAIN_TRACK[START_INDEX[color]];
      if (startCoord.row === r && startCoord.col === c) {
        return '';
      }
    }

    // Star squares
    for (const idx of STAR_GLOBAL_INDICES) {
      const sc = MAIN_TRACK[idx];
      if (sc.row === r && sc.col === c) {
        return 'bg-[#bdbdbd]';
      }
    }

    return 'bg-white';
  };

  const getCellInlineBg = (r: number, c: number): string | undefined => {
    for (const color of ['green', 'yellow', 'red', 'blue'] as PlayerColor[]) {
      if (HOME_COLUMN[color].some((p) => p.row === r && p.col === c)) {
        return COLOR_THEME[color].cellBg;
      }
      const startCoord = MAIN_TRACK[START_INDEX[color]];
      if (startCoord.row === r && startCoord.col === c) {
        return COLOR_THEME[color].cellBg;
      }
    }
    return undefined;
  };

  // Group tokens occupying exact same board coordinates so stacked tokens offset neatly
  const tokenRenderList: Array<{
    color: PlayerColor;
    idx: number;
    row: number;
    col: number;
    stackOffsetX: number;
    stackOffsetY: number;
    isMovable: boolean;
  }> = [];

  const posMap = new Map<string, Array<{ color: PlayerColor; idx: number; row: number; col: number }>>();
  for (const color of activeColors) {
    tokens[color].forEach((progress, idx) => {
      const coord = getTokenCoord(color, idx, progress);
      const key = `${coord.row.toFixed(1)},${coord.col.toFixed(1)}`;
      const arr = posMap.get(key) || [];
      arr.push({ color, idx, row: coord.row, col: coord.col });
      posMap.set(key, arr);
    });
  }

  for (const group of posMap.values()) {
    group.forEach((item, gIdx) => {
      const angle = group.length > 1 ? (gIdx / group.length) * Math.PI * 2 : 0;
      const radius = group.length > 1 ? 0.16 : 0;
      tokenRenderList.push({
        ...item,
        stackOffsetX: Math.cos(angle) * radius,
        stackOffsetY: Math.sin(angle) * radius,
        isMovable: item.color === currentTurn && movableTokens.includes(item.idx),
      });
    });
  }

  return (
    <div className="relative w-[min(100%,calc(100dvh-252px),390px)] max-w-[390px] aspect-square rounded-2xl p-1.5 bg-[#7a4b26] shadow-[0_14px_32px_rgba(0,0,0,0.65)] border-2 border-amber-700/60 select-none shrink-0">
      <div className="relative w-full h-full rounded-xl overflow-hidden bg-slate-800 grid grid-cols-[repeat(15,minmax(0,1fr))] grid-rows-[repeat(15,minmax(0,1fr))]">
        {/* 15x15 Grid Cells */}
        {Array.from({ length: 15 }).map((_, r) =>
          Array.from({ length: 15 }).map((__, c) => {
            // Skip inner yard tiles so we render clean corner yard boxes
            const inTopLeft = r < 6 && c < 6;
            const inTopRight = r < 6 && c > 8;
            const inBottomLeft = r > 8 && c < 6;
            const inBottomRight = r > 8 && c > 8;
            const inCenter = r >= 6 && r <= 8 && c >= 6 && c <= 8;

            if (inTopLeft || inTopRight || inBottomLeft || inBottomRight || inCenter) {
              return <div key={`${r}-${c}`} className="pointer-events-none" />;
            }

            const inlineBg = getCellInlineBg(r, c);
            const isStar = Array.from(STAR_GLOBAL_INDICES).some(
              (idx) => MAIN_TRACK[idx].row === r && MAIN_TRACK[idx].col === c
            );
            const isStart = (['green', 'yellow', 'red', 'blue'] as PlayerColor[]).some(
              (col) => MAIN_TRACK[START_INDEX[col]].row === r && MAIN_TRACK[START_INDEX[col]].col === c
            );

            return (
              <div
                key={`${r}-${c}`}
                style={inlineBg ? { backgroundColor: inlineBg } : undefined}
                className={`border-[0.5px] border-slate-700/80 flex items-center justify-center ${getCellStyle(
                  r,
                  c
                )}`}
              >
                {isStar && <Star className="w-3.5 h-3.5 text-slate-600 fill-slate-600" />}
                {isStart && <Globe className="w-3.5 h-3.5 text-black/45" />}
              </div>
            );
          })
        )}

        {/* 4 Corner Yards */}
        {(
          [
            { color: 'green' as PlayerColor, pos: 'top-0 left-0', innerBg: 'bg-[#147a34]' },
            { color: 'yellow' as PlayerColor, pos: 'top-0 right-0', innerBg: 'bg-[#b78911]' },
            { color: 'red' as PlayerColor, pos: 'bottom-0 left-0', innerBg: 'bg-[#a61f1a]' },
            { color: 'blue' as PlayerColor, pos: 'bottom-0 right-0', innerBg: 'bg-[#175ea8]' },
          ] as const
        ).map((yard) => (
          <div
            key={yard.color}
            style={{ backgroundColor: COLOR_THEME[yard.color].yardBg }}
            className={`absolute ${yard.pos} w-[40%] h-[40%] p-[6.5%] border border-slate-800`}
          >
            <div className={`w-full h-full rounded-xl ${yard.innerBg} grid grid-cols-2 grid-rows-2 p-[12%] gap-[14%] shadow-inner`}>
              {[0, 1, 2, 3].map((slot) => (
                <div
                  key={slot}
                  className="rounded-full bg-black/25 border border-black/15"
                />
              ))}
            </div>
          </div>
        ))}

        {/* Center 3x3 4-Triangle Finish Home */}
        <div className="absolute left-[40%] top-[40%] w-[20%] h-[20%] border border-slate-800">
          <svg viewBox="0 0 100 100" className="w-full h-full block">
            {/* Green Left */}
            <polygon points="0,0 50,50 0,100" fill="#1ea849" stroke="#1e293b" strokeWidth="1.5" />
            {/* Yellow Top */}
            <polygon points="0,0 100,0 50,50" fill="#efc11a" stroke="#1e293b" strokeWidth="1.5" />
            {/* Blue Right */}
            <polygon points="100,0 100,100 50,50" fill="#2585e8" stroke="#1e293b" strokeWidth="1.5" />
            {/* Red Bottom */}
            <polygon points="0,100 100,100 50,50" fill="#e33229" stroke="#1e293b" strokeWidth="1.5" />
          </svg>
        </div>

        {/* Animated Tokens */}
        {tokenRenderList.map((tok) => {
          const leftPct = ((tok.col + 0.5 + tok.stackOffsetX) / 15) * 100;
          const topPct = ((tok.row + 0.5 + tok.stackOffsetY) / 15) * 100;
          const theme = COLOR_THEME[tok.color];

          return (
            <button
              key={`${tok.color}-${tok.idx}`}
              type="button"
              onClick={() => tok.isMovable && onTokenClick(tok.color, tok.idx)}
              style={{
                left: `${leftPct}%`,
                top: `${topPct}%`,
                transform: 'translate(-50%, -50%)',
              }}
              aria-label={`${tok.color} token ${tok.idx + 1}`}
              className={`absolute w-[6.8%] h-[6.8%] rounded-full transition-all duration-200 flex items-center justify-center ${
                tok.isMovable
                  ? 'z-30 scale-125 cursor-pointer ring-3 ring-white shadow-[0_0_12px_rgba(255,255,255,0.95)]'
                  : 'z-20 cursor-default'
              }`}
            >
              <span
                style={{
                  backgroundColor: theme.tokenFill,
                  borderColor: '#fef08a',
                }}
                className="w-full h-full rounded-full border-2 shadow-[0_2px_4px_rgba(0,0,0,0.6)] flex items-center justify-center"
              >
                <span className="w-[62%] h-[62%] rounded-full bg-white flex items-center justify-center text-[7px] leading-none">
                  <span style={{ color: theme.tokenStroke }}>♛</span>
                </span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
