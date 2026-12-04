/**
 * Sensors S11a: while a new Capital is being placed in a sensors room the
 * build camera is locked round your ship (`structures/buildCameraBounds.ts`);
 * this says so. A Prompt (top centre, the one place banners live); the
 * placing strip's ✕ cancels the Capital, which unlocks the screen and hides
 * this. Reads the store for build mode and the kind; the room's sensors flag
 * is a welcome-time mirror field, polled at low cadence.
 */
import { memo, useEffect, useState } from 'react';
import { EqxPrompt } from '../../ui/index.js';
import { useUIStore } from '../state/store';
import { getGameClient } from '../net/clientSingleton';
import { capitalLockOn } from '../structures/buildCameraBounds.js';

export const CAPITAL_LOCK_TEXT = 'Screen locked until capital placed';
const POLL_MS = 500;

export const CapitalLockBanner = memo(function CapitalLockBanner(): JSX.Element | null {
  const buildMode = useUIStore((s) => s.buildMode);
  const placementKind = useUIStore((s) => s.placementKind);
  const [sensors, setSensors] = useState(() => getGameClient()?.mirror.sensors === true);
  useEffect(() => {
    const t = setInterval(() => setSensors(getGameClient()?.mirror.sensors === true), POLL_MS);
    return () => clearInterval(t);
  }, []);
  if (!capitalLockOn(sensors, buildMode, placementKind)) return null;
  return <EqxPrompt tone="warn" message={CAPITAL_LOCK_TEXT} data-testid="capital-lock-banner" />;
});
