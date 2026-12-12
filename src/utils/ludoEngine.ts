import { PlayerColor } from '../types';

export interface Coord {
  row: number;
  col: number;
}

// 52-cell clockwise main track starting at Red's start square (13, 6)
export const MAIN_TRACK: Coord[] = [
  { row: 13, col: 6 }, // 0: Red start (Safe)
  { row: 12, col: 6 },
  { row: 11, col: 6 },
  { row: 10, col: 6 },
  { row: 9, col: 6 },
  { row: 8, col: 5 },
  { row: 8, col: 4 },
  { row: 8, col: 3 },
  { row: 8, col: 2 },  // 8: Star (Safe)
  { row: 8, col: 1 },
  { row: 8, col: 0 },
  { row: 7, col: 0 },
  { row: 6, col: 0 },
  { row: 6, col: 1 },  // 13: Green start (Safe)
  { row: 6, col: 2 },
  { row: 6, col: 3 },
  { row: 6, col: 4 },
  { row: 6, col: 5 },
  { row: 5, col: 6 },
  { row: 4, col: 6 },
  { row: 3, col: 6 },
  { row: 2, col: 6 },  // 21: Star (Safe)
  { row: 1, col: 6 },
  { row: 0, col: 6 },
  { row: 0, col: 7 },
  { row: 0, col: 8 },
  { row: 1, col: 8 },  // 26: Yellow start (Safe)
  { row: 2, col: 8 },
  { row: 3, col: 8 },
  { row: 4, col: 8 },
  { row: 5, col: 8 },
  { row: 6, col: 9 },
  { row: 6, col: 10 },
  { row: 6, col: 11 },
  { row: 6, col: 12 }, // 34: Star (Safe)
  { row: 6, col: 13 },
  { row: 6, col: 14 },
  { row: 7, col: 14 },
  { row: 8, col: 14 },
  { row: 8, col: 13 }, // 39: Blue start (Safe)
  { row: 8, col: 12 },
  { row: 8, col: 11 },
  { row: 8, col: 10 },
  { row: 8, col: 9 },
  { row: 9, col: 8 },
  { row: 10, col: 8 },
  { row: 11, col: 8 },
  { row: 12, col: 8 }, // 47: Star (Safe)
  { row: 13, col: 8 },
  { row: 14, col: 8 },
  { row: 14, col: 7 },
  { row: 14, col: 6 },
];

export const START_INDEX: Record<PlayerColor, number> = {
  red: 0,
  green: 13,
  yellow: 26,
  blue: 39,
};

export const SAFE_GLOBAL_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
export const STAR_GLOBAL_INDICES = new Set([8, 21, 34, 47]);

export const HOME_COLUMN: Record<PlayerColor, Coord[]> = {
  red: [
    { row: 13, col: 7 },
    { row: 12, col: 7 },
    { row: 11, col: 7 },
    { row: 10, col: 7 },
    { row: 9, col: 7 },
  ],
  green: [
    { row: 7, col: 1 },
    { row: 7, col: 2 },
    { row: 7, col: 3 },
    { row: 7, col: 4 },
    { row: 7, col: 5 },
  ],
  yellow: [
    { row: 1, col: 7 },
    { row: 2, col: 7 },
    { row: 3, col: 7 },
    { row: 4, col: 7 },
    { row: 5, col: 7 },
  ],
  blue: [
    { row: 7, col: 13 },
    { row: 7, col: 12 },
    { row: 7, col: 11 },
    { row: 7, col: 10 },
    { row: 7, col: 9 },
  ],
};

// Yard token coordinates (fractional grid coordinates inside the 6x6 yards)
export const YARD_SLOTS: Record<PlayerColor, Coord[]> = {
  green: [
    { row: 1.9, col: 1.9 },
    { row: 1.9, col: 3.1 },
    { row: 3.1, col: 1.9 },
    { row: 3.1, col: 3.1 },
  ],
  yellow: [
    { row: 1.9, col: 10.9 },
    { row: 1.9, col: 12.1 },
    { row: 3.1, col: 10.9 },
    { row: 3.1, col: 12.1 },
  ],
  red: [
    { row: 10.9, col: 1.9 },
    { row: 10.9, col: 3.1 },
    { row: 12.1, col: 1.9 },
    { row: 12.1, col: 3.1 },
  ],
  blue: [
    { row: 10.9, col: 10.9 },
    { row: 10.9, col: 12.1 },
    { row: 12.1, col: 10.9 },
    { row: 12.1, col: 12.1 },
  ],
};

export const HOME_FINISH_POS: Record<PlayerColor, Coord> = {
  green: { row: 7, col: 6.2 },
  yellow: { row: 6.2, col: 7 },
  blue: { row: 7, col: 7.8 },
  red: { row: 7.8, col: 7 },
};

// Token progress: -1 = in yard, 0..50 = outer track, 51..55 = home column, 56 = home center
export function getGlobalTrackIndex(color: PlayerColor, progress: number): number | null {
  if (progress < 0 || progress > 50) return null;
  return (START_INDEX[color] + progress) % 52;
}

export function getTokenCoord(color: PlayerColor, tokenIndex: number, progress: number): Coord {
  if (progress < 0) {
    return YARD_SLOTS[color][tokenIndex];
  }
  if (progress <= 50) {
    const idx = getGlobalTrackIndex(color, progress)!;
    return MAIN_TRACK[idx];
  }
  if (progress <= 55) {
    return HOME_COLUMN[color][progress - 51];
  }
  return HOME_FINISH_POS[color];
}

export function canTokenMove(progress: number, dice: number): boolean {
  if (progress === 56) return false;
  if (progress === -1) return dice === 6;
  return progress + dice <= 56;
}

export function getMovableTokenIndices(tokens: number[], dice: number): number[] {
  const valid: number[] = [];
  tokens.forEach((p, i) => {
    if (canTokenMove(p, dice)) valid.push(i);
  });
  return valid;
}

export function pickSmartBotToken(
  botColor: PlayerColor,
  allTokens: Record<PlayerColor, number[]>,
  activeColors: PlayerColor[],
  dice: number,
  teamMode: boolean
): number {
  const botTokens = allTokens[botColor];
  const movable = getMovableTokenIndices(botTokens, dice);
  if (movable.length === 0) return -1;
  if (movable.length === 1) return movable[0];

  const isAlly = (c1: PlayerColor, c2: PlayerColor) => {
    if (c1 === c2) return true;
    if (!teamMode) return false;
    return (
      (c1 === 'red' && c2 === 'yellow') ||
      (c1 === 'yellow' && c2 === 'red') ||
      (c1 === 'green' && c2 === 'blue') ||
      (c1 === 'blue' && c2 === 'green')
    );
  };

  let bestIdx = movable[0];
  let bestScore = -999;

  for (const idx of movable) {
    const cur = botTokens[idx];
    const next = cur === -1 ? 0 : cur + dice;
    let score = 0;

    if (cur === -1 && dice === 6) score += 45;
    if (next === 56) score += 80;
    if (next >= 51 && cur < 51) score += 50;

    const nextGlobal = getGlobalTrackIndex(botColor, next);
    if (nextGlobal !== null) {
      if (SAFE_GLOBAL_INDICES.has(nextGlobal)) {
        score += 30;
      } else {
        // Check capture potential
        for (const other of activeColors) {
          if (isAlly(botColor, other)) continue;
          for (const oppProg of allTokens[other]) {
            const oppGlobal = getGlobalTrackIndex(other, oppProg);
            if (oppGlobal === nextGlobal) {
              score += 95;
            }
          }
        }
      }
    }

    // Prefer advancing leading tokens slightly if no special event
    score += next * 0.25;

    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  }

  return bestIdx;
}
