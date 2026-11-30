/**
 * No-power look PR 2: the default dark lamps + red pair on power users with
 * no body look of their own (structureNoPowerLamps.ts).
 */
import { describe, expect, it } from 'vitest';
import type { StructureRenderState } from '../../../core/contracts/IRenderer.js';
import { STRUCTURE_KINDS_LIST, type StructureKindId } from '../../../shared-types/structureKinds.js';
import { BODY_STATUS_HOOKS, STYLE_C_FAMILIES } from './structureStyleC.js';
import './structureVisuals.js'; // registers the lamp plan source
import { AMBER_FLASH_TICKS } from './structureStyleC.transport.chamber.js';
import { partsGaugeCode } from './structurePartsGauges.js';
import { LAMPS_DARK, LAMPS_RED, kindLamps, noPowerLampCode, noPowerLampKinds, redLampPair } from './structureNoPowerLamps.js';

const OWN = Object.assign({}, ...Object.values(STYLE_C_FAMILIES).map((f) => f.status ?? {}));
const DEFAULT = noPowerLampKinds(OWN);
const row = (o: Partial<StructureRenderState>): StructureRenderState => ({ built: true, powered: true, ...o }) as StructureRenderState;
const LAMP_PACK = 8192;

describe('default no-power lamps', () => {
  it('go on exactly the power users with no body look of their own', () => {
    for (const k of STRUCTURE_KINDS_LIST) {
      expect(DEFAULT.includes(k.id), k.id).toBe(k.powerConsumption > 0 && OWN[k.id] === undefined);
    }
    expect(DEFAULT).toContain('shipyard');
    expect(DEFAULT).toContain('turret');
    // Kinds that already go dark keep their own look.
    for (const k of ['refinery', 'smelter', 'shield_pylon', 'teleporter'] as StructureKindId[]) expect(DEFAULT, k).not.toContain(k);
  });

  it('a kind with a look of its own draws no default lamps when unpowered', () => {
    const off = row({ powered: false });
    for (const k of Object.keys(OWN) as StructureKindId[]) {
      expect(BODY_STATUS_HOOKS[k]!.code(k, off, AMBER_FLASH_TICKS) < LAMP_PACK, k).toBe(true);
    }
  });

  it('never gives a power store a body hook (its charge bar would hide)', () => {
    for (const k of STRUCTURE_KINDS_LIST) {
      if ((k.powerStorageCapacity ?? 0) > 0) expect(DEFAULT, k.id).not.toContain(k.id);
    }
  });

  it('dark with the red pair blinking: two states only, so the cached overlays never grow', () => {
    const off = row({ powered: false });
    const seen = new Set<number>();
    for (let t = 0; t < 200; t++) seen.add(noPowerLampCode('shipyard', off, t));
    expect([...seen].sort()).toEqual([LAMPS_DARK, LAMPS_RED]);
    expect(noPowerLampCode('shipyard', off, 0)).toBe(LAMPS_DARK);
    expect(noPowerLampCode('shipyard', off, AMBER_FLASH_TICKS)).toBe(LAMPS_RED);
  });

  it('a powered or unbuilt building is unchanged', () => {
    for (const k of DEFAULT) {
      expect(noPowerLampCode(k, row({}), 7), k).toBe(0);
      expect(noPowerLampCode(k, row({ built: false, powered: false }), 7), k).toBe(0);
      expect(noPowerLampCode(k, undefined, 7), k).toBe(0);
      // With power the hook is just the gauges it had before.
      expect(BODY_STATUS_HOOKS[k]?.code(k, row({}), 7) ?? 0, k).toBe(1024 * partsGaugeCode(k, row({})));
    }
  });

  it('works alongside a level gauge: both codes ride one number', () => {
    const off = row({ powered: false, minerals: 1e9 });
    const code = BODY_STATUS_HOOKS.miner!.code('miner', off, AMBER_FLASH_TICKS);
    expect(Math.floor(code / LAMP_PACK)).toBe(LAMPS_RED);
    expect(code % LAMP_PACK).toBe(1024 * partsGaugeCode('miner', off));
  });

  it('finds lamps in each kind\'s own art, and a red pair among them', () => {
    for (const k of DEFAULT) {
      const ls = kindLamps(k);
      expect(ls.length, k).toBeGreaterThan(0);
      const [a, b] = redLampPair(k);
      expect(a, k).toBeGreaterThanOrEqual(0);
      expect(b, k).toBeLessThan(ls.length);
      if (ls.length > 1) expect(b, k).toBeGreaterThan(a);
    }
  });
});
