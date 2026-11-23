export function isHtmlSecurityInterstitial(content: string): boolean {
  const trimmed = String(content || '').replace(/^\uFEFF/, '').trimStart();
  if (!trimmed) return false;
  const lowerStart = trimmed.slice(0, 64).toLowerCase();
  return (
    trimmed.startsWith('<') ||
    lowerStart.startsWith('<!doctype') ||
    lowerStart.startsWith('<html')
  );
}

export function validateLocalBridgePythonSource(content: string): { ok: true } | { ok: false; error: string } {
  const text = String(content || '').replace(/^\uFEFF/, '');
  if (!text.trim()) {
    return { ok: false, error: 'local_blender_bridge.py is empty.' };
  }
  if (isHtmlSecurityInterstitial(text)) {
    return {
      ok: false,
      error:
        'Rejected local_blender_bridge.py: received an HTML page (such as a proxy "Cookie check" page) instead of Python source code.',
    };
  }
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() || '';
  if (!firstLine.startsWith('#!/usr/bin/env python')) {
    return {
      ok: false,
      error: `Invalid local_blender_bridge.py header (${firstLine.slice(0, 40) || 'empty'}). Expected Python shebang.`,
    };
  }
  if (text.length < 5000) {
    return {
      ok: false,
      error: 'local_blender_bridge.py appears truncated (unexpectedly small file size).',
    };
  }
  const requiredMarkers = ['SCENE_BUILDER_SOURCE', 'def create_bridge_server', 'ThreadingHTTPServer', '127.0.0.1'];
  for (const marker of requiredMarkers) {
    if (!text.includes(marker)) {
      return {
        ok: false,
        error: `Invalid local_blender_bridge.py: missing required bridge symbol "${marker}".`,
      };
    }
  }
  return { ok: true };
}

export function validateBridgeTextAsset(
  filename: string,
  content: string
): { ok: true } | { ok: false; error: string } {
  if (!String(content || '').trim()) {
    return { ok: false, error: `${filename} is empty.` };
  }
  if (isHtmlSecurityInterstitial(content)) {
    return {
      ok: false,
      error: `Rejected ${filename}: received an HTML security page instead of the expected script.`,
    };
  }
  if (filename.endsWith('.py')) {
    return validateLocalBridgePythonSource(content);
  }
  return { ok: true };
}
