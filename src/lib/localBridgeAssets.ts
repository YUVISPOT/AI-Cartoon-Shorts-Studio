import localBlenderBridgePy from '../../local_blender_bridge.py?raw';
import installLocalBridgePs1 from '../../install_local_blender_bridge.ps1?raw';
import startLocalBridgePs1 from '../../start_local_blender_bridge.ps1?raw';
import startLocalStudioPs1 from '../../start_local_studio.ps1?raw';
import localBlenderSetupMd from '../../LOCAL_BLENDER_SETUP.md?raw';
import { validateBridgeTextAsset } from '../shared/bridgeAssetValidation';

export type LocalBridgeAssetId = 'script' | 'install-ps1' | 'start-ps1' | 'studio-ps1' | 'setup-md';

export interface LocalBridgeAssetSpec {
  id: LocalBridgeAssetId;
  filename: string;
  href: string;
  mimeType: string;
  content: string;
}

export const LOCAL_BRIDGE_ASSETS: Record<LocalBridgeAssetId, LocalBridgeAssetSpec> = {
  script: {
    id: 'script',
    filename: 'local_blender_bridge.py',
    href: '/api/blender/local-bridge/script',
    mimeType: 'text/x-python;charset=utf-8',
    content: localBlenderBridgePy,
  },
  'install-ps1': {
    id: 'install-ps1',
    filename: 'install_local_blender_bridge.ps1',
    href: '/api/blender/local-bridge/install-ps1',
    mimeType: 'text/plain;charset=utf-8',
    content: installLocalBridgePs1,
  },
  'start-ps1': {
    id: 'start-ps1',
    filename: 'start_local_blender_bridge.ps1',
    href: '/api/blender/local-bridge/start-ps1',
    mimeType: 'text/plain;charset=utf-8',
    content: startLocalBridgePs1,
  },
  'studio-ps1': {
    id: 'studio-ps1',
    filename: 'start_local_studio.ps1',
    href: '/api/blender/local-bridge/studio-ps1',
    mimeType: 'text/plain;charset=utf-8',
    content: startLocalStudioPs1,
  },
  'setup-md': {
    id: 'setup-md',
    filename: 'LOCAL_BLENDER_SETUP.md',
    href: '/api/blender/local-bridge/setup-md',
    mimeType: 'text/markdown;charset=utf-8',
    content: localBlenderSetupMd,
  },
};

export function downloadLocalBridgeAsset(assetId: LocalBridgeAssetId): void {
  const asset = LOCAL_BRIDGE_ASSETS[assetId];
  const check = validateBridgeTextAsset(asset.filename, asset.content);
  if (!check.ok) {
    throw new Error(check.error);
  }

  const blob = new Blob([asset.content], { type: asset.mimeType });
  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = asset.filename;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);
  }
}
