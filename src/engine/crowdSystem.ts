import type {
  CrowdFormationSpec,
  CrowdScaleCategory,
  EnvironmentBiome,
} from '../shared/types';
import { groundAt } from './terrain';

export interface CompiledCrowdMember {
  x: number;
  y: number;
  z: number;
  scale: number;
  variantIdx: number; // 0..3 within atlas row
  frameCol: number;   // 0..5 animation frame
  mirror: number;     // 1 or -1
  seed: number;
}

export interface CompiledInstancedCrowdGroup {
  id: string;
  label: string;
  role: 'soldier' | 'civilian' | 'noble' | 'worker';
  faction: 'american' | 'british' | 'german' | 'neutral';
  mode: 'stand' | 'march' | 'walk';
  prop?: 'rifle' | 'musket' | 'sword' | null;
  members: CompiledCrowdMember[];
}

export function classifyCrowdScaleFromCount(count: number): CrowdScaleCategory {
  if (count <= 1) return 'single';
  if (count === 2) return 'pair';
  if (count <= 10) return 'small_group';
  if (count <= 50) return 'crowd';
  if (count <= 200) return 'army';
  return 'massive_gathering';
}

function hashSeed(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Compiles arbitrarily large 2D crowd formations (NO <=24 cap!) into world-space
 * GPU-instanced member transforms for fast 2D Sprite-Atlas rendering.
 */
export function compileInstancedCrowdGroup(
  cr: CrowdFormationSpec,
  groupIdx: number,
  frame: number,
  shotStartFrame: number,
  fps: number,
  biome: EnvironmentBiome,
  terrP: number
): CompiledInstancedCrowdGroup {
  const count = Math.max(1, Math.min(400, Math.round(cr.count || 1)));
  const faction: CompiledInstancedCrowdGroup['faction'] = cr.faction || 'neutral';
  const rawRole: CompiledInstancedCrowdGroup['role'] =
    cr.role || (faction === 'neutral' ? 'civilian' : 'soldier');
  const role: CompiledInstancedCrowdGroup['role'] =
    faction === 'neutral' && rawRole === 'soldier' ? 'civilian' : rawRole;
  const mode: CompiledInstancedCrowdGroup['mode'] = cr.mode || (role === 'soldier' ? 'march' : 'stand');

  const isSidewalkLine = cr.formation === 'line_sidewalk' || cr.side === 'left_sidewalk' || cr.side === 'right_sidewalk';
  const rows = Math.max(1, cr.rows || (isSidewalkLine ? 2 : Math.min(8, Math.max(3, Math.round(Math.sqrt(count))))));
  const cols = Math.max(1, Math.ceil(count / rows));

  const spX = cr.spacingX || (isSidewalkLine ? 1.15 : 1.12);
  const spZ = cr.spacingZ || (isSidewalkLine ? 1.45 : 1.45);
  const tSec = Math.max(0, (frame - shotStartFrame) / Math.max(1, fps));

  const dirX = cr.dirX ?? 0;
  const dirZ = cr.dirZ ?? (mode === 'march' ? 1 : 0);
  const dl = Math.hypot(dirX, dirZ) || 1;
  const ux = dirX / dl;
  const uz = dirZ / dl;

  const marchSpeed = mode === 'march' ? 1.65 : mode === 'walk' ? 1.15 : 0;
  // Loop marching seamlessly along long avenue so ranks continuously parade through frame
  const rawAdvance = marchSpeed * tSec;

  const members: CompiledCrowdMember[] = [];
  for (let i = 0; i < count; i++) {
    const r = Math.floor(i / cols);
    const c = i % cols;
    const j1 = hashSeed(groupIdx * 971 + i * 13 + 1);
    const j2 = hashSeed(groupIdx * 971 + i * 29 + 7);
    const j3 = hashSeed(groupIdx * 971 + i * 43 + 19);

    let mx: number;
    let mz: number;
    if (isSidewalkLine) {
      // Spread densely along Z on the sidewalk, r rows deep away from curb
      const sideSign = cr.side === 'right_sidewalk' ? 1 : -1;
      const laneIdx = i % rows;
      const rankAlongStreet = Math.floor(i / rows);
      const countAlong = Math.ceil(count / rows);
      mx = cr.originX + sideSign * (laneIdx * spX * 0.95) + (j1 - 0.5) * 0.28;
      mz = cr.originZ + (rankAlongStreet - (countAlong - 1) * 0.5) * spZ + (j2 - 0.5) * 0.34;
    } else {
      // Marching column: `cols` soldiers abreast across X, `rows` ranks deep along Z
      const rankOffset = r - (rows - 1) * 0.5;
      const fileOffset = c - (cols - 1) * 0.5;
      mx = cr.originX + fileOffset * spX + (j1 - 0.5) * 0.14;
      mz = cr.originZ + rankOffset * spZ + (j2 - 0.5) * 0.14;
      if (marchSpeed > 0) {
        mx += ux * rawAdvance;
        mz += uz * rawAdvance;
        // Wrap back smoothly inside the long historic boulevard corridor (-68..+28)
        if (biome === 'historic_street') {
          const span = 88;
          mz = ((((mz + 66) % span) + span) % span) - 66;
        }
      }
    }

    const my = groundAt(mx, mz, terrP, biome);
    const variantIdx = (i + groupIdx) % 4;
    let frameCol = 0;
    if (mode === 'march' || mode === 'walk') {
      const cyclePos = (tSec * 2.2 + (r % 2) * 0.12 + (j3 - 0.5) * 0.08) % 1;
      frameCol = Math.floor(((cyclePos + 1) % 1) * 4); // frames 0..3 walk/march cycle
    } else {
      // Watching / reacting subtle sway or wave between frame 4 (idle watch) and frame 5 (cheer/wave)
      const wavePhase = Math.sin(tSec * 2.6 + i * 0.9 + j3 * 6.28);
      frameCol = wavePhase > 0.65 ? 5 : 4;
    }

    let mirror = 1;
    if (isSidewalkLine) {
      // Face toward road centerline (x = 0)
      mirror = mx > 0 ? -1 : 1;
    } else if (Math.abs(ux) > 0.25) {
      mirror = ux >= 0 ? 1 : -1;
    }

    members.push({
      x: Number(mx.toFixed(2)),
      y: Number(my.toFixed(3)),
      z: Number(mz.toFixed(2)),
      scale: Number((0.92 + j3 * 0.14).toFixed(3)),
      variantIdx,
      frameCol,
      mirror,
      seed: i + groupIdx * 1000,
    });
  }

  const isNonSoldier = role !== 'soldier' || faction === 'neutral';
  const rawProp = cr.prop === undefined ? (isNonSoldier ? null : 'rifle') : cr.prop;
  return {
    id: cr.id || `crowd_${groupIdx}`,
    label: cr.label,
    role,
    faction,
    mode,
    prop: isNonSoldier && rawProp === 'rifle' ? null : rawProp,
    members,
  };
}

/**
 * Builds canonical large-scale formations for marching army + flanking sidewalk civilians.
 */
export function buildHistoricMarchCrowds(shotIdx: number): CrowdFormationSpec[] {
  return [
    {
      id: `army_column_${shotIdx}`,
      label: 'Marching Regiment Column (120 Soldiers)',
      faction: 'american',
      role: 'soldier',
      formation: 'march_column',
      side: 'center',
      scaleCategory: 'army',
      count: 120,
      originX: 0,
      originZ: -18,
      dirX: 0,
      dirZ: 1,
      rows: 20, // 6 wide across boulevard road (|x| <= 3.1m) x 20 deep = 120 soldiers
      spacingX: 1.08,
      spacingZ: 1.85,
      mode: 'march',
      view: 'side',
      prop: 'rifle',
      expression: 'stern',
    },
    {
      id: `civilians_left_${shotIdx}`,
      label: 'Left Sidewalk Watching Civilians (40)',
      faction: 'neutral',
      role: 'civilian',
      formation: 'line_sidewalk',
      side: 'left_sidewalk',
      scaleCategory: 'crowd',
      count: 40,
      originX: -5.9,
      originZ: -4,
      dirX: 1,
      dirZ: 0,
      rows: 2,
      spacingX: 1.15,
      spacingZ: 1.65,
      mode: 'stand',
      view: 'side',
      prop: null,
      expression: 'smile',
    },
    {
      id: `civilians_right_${shotIdx}`,
      label: 'Right Sidewalk Watching Civilians (40)',
      faction: 'neutral',
      role: 'civilian',
      formation: 'line_sidewalk',
      side: 'right_sidewalk',
      scaleCategory: 'crowd',
      count: 40,
      originX: 5.9,
      originZ: -4,
      dirX: -1,
      dirZ: 0,
      rows: 2,
      spacingX: 1.15,
      spacingZ: 1.65,
      mode: 'stand',
      view: 'side',
      prop: null,
      expression: 'smile',
    },
  ];
}
