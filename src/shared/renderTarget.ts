export type AutoProduceRenderTarget = 'auto' | 'blender' | 'webgl_preview';

export function normalizeAutoProduceRenderTarget(value: unknown): AutoProduceRenderTarget {
  if (value === 'blender' || value === 'webgl_preview') return value;
  return 'auto';
}

export function resolveAutoProduceRenderTarget(
  requested: AutoProduceRenderTarget | undefined,
  bridgeAvailable: boolean
): 'blender' | 'webgl_preview' {
  if (requested === 'webgl_preview') return 'webgl_preview';
  if (requested === 'blender') return 'blender';
  return bridgeAvailable ? 'blender' : 'webgl_preview';
}
