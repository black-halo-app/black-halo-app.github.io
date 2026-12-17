import { registerPlugin } from '@capacitor/core';
import { isNative, platform } from './platform';
import type { ExposureRange, Facing } from './sources';

/**
 * EXPERIMENT: exposure on iPhone through the app's own native plugin
 * (ios/App/App/ExposurePlugin.swift), since iOS's web engine doesn't let web
 * content set camera exposure. Only in the iOS app; null everywhere else.
 * Remove this file (and its two uses in sources.ts) if the test fails.
 */
interface ExposurePlugin {
  range(options: { facing: Facing }): Promise<{ supported: boolean; min?: number; max?: number; value?: number }>;
  setBias(options: { facing: Facing; value: number }): Promise<{ applied: Record<string, number | string> }>;
}

const plugin = isNative && platform === 'ios' ? registerPlugin<ExposurePlugin>('Exposure') : null;

/** The native exposure range for the camera facing that way, or null where there's none. */
export async function nativeExposureRange(facing: Facing): Promise<ExposureRange | null> {
  if (!plugin) return null;
  try {
    const r = await plugin.range({ facing });
    if (!r.supported || r.min === undefined || r.max === undefined || r.max <= r.min) return null;
    return { min: r.min, max: r.max, step: 0.1, value: r.value ?? 0 };
  } catch (err) {
    console.warn('Native exposure unavailable', err);
    return null;
  }
}

export async function setNativeExposure(facing: Facing, value: number): Promise<void> {
  if (!plugin) return;
  const { applied } = await plugin.setBias({ facing, value });
  console.info('Native exposure', value, applied);
}
