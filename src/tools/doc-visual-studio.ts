#!/usr/bin/env node

/**
 * doc-visual-studio.ts — Compositor y renderizador visual nativo de GentleVanguard.
 *
 * Implementa el Pipeline Visual Documental en 3 Capas (`NORM-VISUAL-DOCS-001`):
 *   - Capa 1 (`frame-cover`): enmarca arte base (ej. generado con Gemini/Nano Banana)
 *     con el canon GV (paleta `TOKENS-v2.json`, fuentes self-host Poppins/Inter/JetBrains Mono,
 *     ícono oficial transparente `gv-icon-official-transparent.png`, wordmark gradiente 3-stop, badge de versión).
 *   - Capa 2 (`diagram` / `batch`): compila especificaciones declarativas `.gv-diagram.json`
 *     (architecture, components, sequence, pipeline) a láminas PNG 2x homologadas GV,
 *     registrando `sourceSha256` en `visual-manifest.json` para verificación de vigencia.
 *   - Capa 3 (`frame-screenshot`): enmarca capturas de producto/UI con chrome uniforme GV.
 *
 * Uso:
 *   node --import tsx src/tools/doc-visual-studio.ts                          # renderiza diagramas + carátulas y capturas de repos
 *   node --import tsx src/tools/doc-visual-studio.ts --check                  # verifica vigencia SHA-256 y dimensiones exactas
 *   node --import tsx src/tools/doc-visual-studio.ts diagrams                 # renderiza solo docs/assets/diagrams/*.gv-diagram.json
 *   node --import tsx src/tools/doc-visual-studio.ts repos                    # renderiza solo docs/assets/repo-visuals.json (portadas + capturas)
 *   node --import tsx src/tools/doc-visual-studio.ts diagram <spec.json> <out.png>
 *   node --import tsx src/tools/doc-visual-studio.ts frame-cover <art.png> <out.png> --title "..." [--subtitle "..."] [--badge "..."]
 *   node --import tsx src/tools/doc-visual-studio.ts frame-screenshot <shot.png> <out.png> --title "..." [--url "..."] [--badge "..."]
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readJsonOrThrow } from '../core/json-io.js';

export type DiagramAccent = 'cyan' | 'purple' | 'green' | 'amber' | 'neutral';

export interface DiagramNode {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  accent?: DiagramAccent;
  meta?: string[];
}

export interface DiagramLayer {
  id: string;
  label: string;
  tag?: string;
  accent?: DiagramAccent;
  nodes: DiagramNode[];
}

export interface DiagramFlow {
  from: string;
  to: string;
  label?: string;
  accent?: DiagramAccent;
  dashed?: boolean;
}

export interface SequenceActor {
  id: string;
  label: string;
  role?: string;
  accent?: DiagramAccent;
}

export interface SequenceStep {
  from: string;
  to: string;
  label: string;
  detail?: string;
  accent?: DiagramAccent;
  dashed?: boolean;
}

export interface PipelineStage {
  step: string;
  title: string;
  subtitle: string;
  command?: string;
  items: string[];
  accent?: DiagramAccent;
}

export interface GvDiagramSpec {
  id: string;
  kind: 'architecture' | 'components' | 'sequence' | 'pipeline';
  title: string;
  subtitle: string;
  category: string;
  version: string;
  width?: number;
  footerNote?: string;
  layers?: DiagramLayer[];
  flows?: DiagramFlow[];
  actors?: SequenceActor[];
  steps?: SequenceStep[];
  stages?: PipelineStage[];
}

export interface VisualManifestEntry {
  id: string;
  kind: GvDiagramSpec['kind'];
  title: string;
  source: string;
  output: string;
  sourceSha256: string;
  version: string;
  width: number;
}

export interface VisualManifest {
  canon: 'v2.0-APPLICATION-FINAL';
  tokensVersion: string;
  entries: VisualManifestEntry[];
}

export interface VisualCheckFinding {
  id: string;
  file: string;
  message: string;
}

export interface VisualCheckReport {
  ok: boolean;
  checked: number;
  findings: VisualCheckFinding[];
}

export type RepoCoverEmblem =
  | 'stack-core'
  | 'stack-public'
  | 'music'
  | 'agenda'
  | 'deck'
  | 'voice-studio'
  | 'connect'
  | 'web-presence';

export interface RepoCoverSpec {
  id: string;
  repo: string;
  category: string;
  title: string;
  subtitle: string;
  version: string;
  chips: string[];
  emblem: RepoCoverEmblem;
  output: string;
}

export interface RepoScreenshotSpec {
  id: string;
  repo: string;
  source: string;
  output: string;
  title: string;
  url?: string;
  badge?: string;
  width?: number;
}

export interface RepoVisualsConfig {
  canon: 'v2.0-APPLICATION-FINAL';
  coverWidth: number;
  coverHeight: number;
  covers: RepoCoverSpec[];
  screenshots: RepoScreenshotSpec[];
}

export interface RepoCoverManifestEntry {
  id: string;
  repo: string;
  output: string;
  specSha256: string;
  outputSha256: string;
  width: number;
  height: number;
}

export interface RepoScreenshotManifestEntry {
  id: string;
  repo: string;
  source: string;
  output: string;
  sourceSha256: string;
  specSha256: string;
  outputSha256: string;
  width: number;
  height: number;
}

export interface RepoVisualsManifest {
  canon: 'v2.0-APPLICATION-FINAL';
  tokensVersion: string;
  templateHash: string;
  expectedCoverPixels: { width: number; height: number };
  covers: RepoCoverManifestEntry[];
  screenshots: RepoScreenshotManifestEntry[];
}

interface TokensV2 {
  version: string;
  color: {
    background: {
      base: { $value: string };
      elevated: { $value: string };
      deep: { $value: string };
    };
    accent: {
      cyan: { $value: string };
      cyanSoft: { $value: string };
      purple: { $value: string };
      accentAltText: { $value: string };
      gold: { $value: string };
    };
    surface: {
      base: { $value: string };
      raised: { $value: string };
      glass: { $value: string };
      glassBorder: { $value: string };
    };
    text: {
      primary: { $value: string };
      secondary: { $value: string };
      muted: { $value: string };
    };
    status: {
      success: { $value: string };
      warning: { $value: string };
      error: { $value: string };
      info: { $value: string };
    };
  };
  gradient: {
    primary: { $value: string };
  };
}

export interface BrandAssetsBundle {
  tokens: TokensV2;
  fontCss: string;
  logoSvgDataUri: string;
}

const DEFAULT_DIAGRAMS_DIR = 'docs/assets/diagrams';
const DEFAULT_REPO_VISUALS_CONFIG = 'docs/assets/repo-visuals.json';
const DEFAULT_REPO_VISUALS_MANIFEST = 'docs/assets/repo-visuals-manifest.json';
const REPO_COVER_TEMPLATE_VERSION = 'gv-repo-cover-v1.1.0';
const REPO_SCREENSHOT_TEMPLATE_VERSION = 'gv-repo-shot-v1.1.0';
const OFFICIAL_TRANSPARENT_ICON_PARTS = [
  'assets',
  'brand',
  'gentle-vanguard',
  'v2',
  'raster',
  'official',
  'derived',
  'gv-icon-official-transparent.png',
] as const;

const ACCENT_STYLES: Record<
  DiagramAccent,
  { border: string; bg: string; pillBg: string; pillText: string; dot: string; stroke: string }
> = {
  cyan: {
    border: 'rgba(6, 182, 212, 0.48)',
    bg: 'rgba(6, 182, 212, 0.08)',
    pillBg: 'rgba(6, 182, 212, 0.16)',
    pillText: '#67e8f9',
    dot: '#06B6D4',
    stroke: '#06B6D4',
  },
  purple: {
    border: 'rgba(139, 92, 246, 0.48)',
    bg: 'rgba(139, 92, 246, 0.09)',
    pillBg: 'rgba(139, 92, 246, 0.18)',
    pillText: '#c4b5fd',
    dot: '#8B5CF6',
    stroke: '#a78bfa',
  },
  green: {
    border: 'rgba(74, 222, 128, 0.42)',
    bg: 'rgba(74, 222, 128, 0.08)',
    pillBg: 'rgba(74, 222, 128, 0.15)',
    pillText: '#86efac',
    dot: '#4ade80',
    stroke: '#4ade80',
  },
  amber: {
    border: 'rgba(244, 187, 79, 0.45)',
    bg: 'rgba(244, 187, 79, 0.08)',
    pillBg: 'rgba(244, 187, 79, 0.16)',
    pillText: '#fde68a',
    dot: '#f4bb4f',
    stroke: '#f4bb4f',
  },
  neutral: {
    border: 'rgba(139, 149, 168, 0.30)',
    bg: 'rgba(26, 31, 42, 0.76)',
    pillBg: 'rgba(139, 149, 168, 0.16)',
    pillText: '#c4cdd8',
    dot: '#8b95a8',
    stroke: '#8b95a8',
  },
};

function toPosix(p: string): string {
  return p.replaceAll('\\', '/');
}

export function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

export function sha256Text(text: string): string {
  return createHash('sha256').update(text, 'utf-8').digest('hex');
}

export function sha256File(absPath: string): string {
  return createHash('sha256').update(readFileSync(absPath)).digest('hex');
}

export function readPngDimensions(absPath: string): { width: number; height: number } | null {
  const buf = readFileSync(absPath);
  if (buf.length < 24 || buf.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') {
    return null;
  }
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

export function computeRepoTemplateHash(root: string): string {
  const tokensPath = join(root, 'docs', 'brand', 'TOKENS-v2.json');
  const officialIconPath = join(root, ...OFFICIAL_TRANSPARENT_ICON_PARTS);
  const fallbackSvgPath = join(
    root,
    'assets',
    'brand',
    'gentle-vanguard',
    'v2',
    'svg',
    'icons',
    'gv-transparent.svg',
  );
  const logoPath = existsSync(officialIconPath) ? officialIconPath : fallbackSvgPath;
  const parts = [
    REPO_COVER_TEMPLATE_VERSION,
    REPO_SCREENSHOT_TEMPLATE_VERSION,
    existsSync(tokensPath) ? readFileSync(tokensPath, 'utf-8') : '',
    existsSync(logoPath) ? sha256File(logoPath) : '',
  ];
  return sha256Text(parts.join('\n---\n'));
}

function fileToDataUri(absPath: string, mime: string): string {
  const b64 = readFileSync(absPath).toString('base64');
  return `data:${mime};base64,${b64}`;
}

export function loadBrandAssets(root: string): BrandAssetsBundle {
  const tokens = readJsonOrThrow<TokensV2>(join(root, 'docs', 'brand', 'TOKENS-v2.json'));
  const fontsDir = join(root, 'assets', 'fonts');
  const fontSpecs: Array<{ family: string; weight: number; file: string }> = [
    { family: 'Poppins', weight: 500, file: 'Poppins-500.woff2' },
    { family: 'Poppins', weight: 600, file: 'Poppins-600.woff2' },
    { family: 'Poppins', weight: 700, file: 'Poppins-700.woff2' },
    { family: 'Inter', weight: 400, file: 'Inter-400.woff2' },
    { family: 'Inter', weight: 500, file: 'Inter-500.woff2' },
    { family: 'Inter', weight: 600, file: 'Inter-600.woff2' },
    { family: 'Inter', weight: 700, file: 'Inter-700.woff2' },
    { family: 'JetBrains Mono NL', weight: 400, file: 'JetBrainsMono-400.woff2' },
    { family: 'JetBrains Mono NL', weight: 500, file: 'JetBrainsMono-500.woff2' },
    { family: 'JetBrains Mono NL', weight: 600, file: 'JetBrainsMono-600.woff2' },
  ];

  const fontRules: string[] = [];
  for (const spec of fontSpecs) {
    const abs = join(fontsDir, spec.file);
    if (!existsSync(abs)) continue;
    const uri = fileToDataUri(abs, 'font/woff2');
    fontRules.push(
      `@font-face { font-family: '${spec.family}'; font-weight: ${spec.weight}; font-style: normal; font-display: block; src: url('${uri}') format('woff2'); }`,
    );
  }

  const officialTransparentPng = join(root, ...OFFICIAL_TRANSPARENT_ICON_PARTS);
  const transparentSvg = join(
    root,
    'assets',
    'brand',
    'gentle-vanguard',
    'v2',
    'svg',
    'icons',
    'gv-transparent.svg',
  );
  const fallbackLogo = join(root, 'assets', 'logo.svg');
  let logoSvgDataUri = '';
  if (existsSync(officialTransparentPng)) {
    logoSvgDataUri = fileToDataUri(officialTransparentPng, 'image/png');
  } else if (existsSync(transparentSvg)) {
    logoSvgDataUri = fileToDataUri(transparentSvg, 'image/svg+xml');
  } else if (existsSync(fallbackLogo)) {
    logoSvgDataUri = fileToDataUri(fallbackLogo, 'image/svg+xml');
  }

  return {
    tokens,
    fontCss: fontRules.join('\n'),
    logoSvgDataUri,
  };
}

function basePlateStyles(brand: BrandAssetsBundle, width: number): string {
  const c = brand.tokens.color;
  const grad = brand.tokens.gradient.primary.$value;
  return `
    ${brand.fontCss}
    * { box-sizing: border-box; margin: 0; padding: 0; }
    html, body {
      width: ${width}px;
      background: ${c.background.base.$value};
      color: ${c.text.primary.$value};
      font-family: 'Inter', system-ui, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .gv-canvas {
      position: relative;
      width: ${width}px;
      padding: 28px;
      background:
        radial-gradient(circle at 12% 8%, rgba(110, 77, 235, 0.20) 0%, transparent 44%),
        radial-gradient(circle at 88% 12%, rgba(6, 182, 212, 0.16) 0%, transparent 42%),
        radial-gradient(circle at 50% 100%, rgba(139, 92, 246, 0.12) 0%, transparent 48%),
        ${c.background.base.$value};
      overflow: hidden;
    }
    .gv-canvas::before {
      content: '';
      position: absolute;
      inset: 0;
      background-image: radial-gradient(rgba(139, 149, 168, 0.15) 1px, transparent 1px);
      background-size: 24px 24px;
      pointer-events: none;
    }
    .gv-frame {
      position: relative;
      z-index: 1;
      border-radius: 20px;
      background: rgba(15, 20, 34, 0.88);
      border: 1px solid rgba(167, 139, 250, 0.28);
      box-shadow: 0 20px 60px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(6, 182, 212, 0.12) inset;
      overflow: hidden;
    }
    .gv-top-ribbon {
      height: 4px;
      width: 100%;
      background: ${grad};
    }
    .gv-header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 24px;
      padding: 24px 28px 20px;
      border-bottom: 1px solid rgba(139, 149, 168, 0.18);
      background: linear-gradient(180deg, rgba(26, 31, 42, 0.72) 0%, rgba(15, 20, 34, 0.2) 100%);
    }
    .gv-brand-row {
      display: flex;
      align-items: center;
      gap: 10px;
      margin-bottom: 10px;
    }
    .gv-logo {
      width: 32px;
      height: 32px;
      object-fit: contain;
    }
    .gv-wordmark {
      font-family: 'Poppins', sans-serif;
      font-weight: 700;
      font-size: 17px;
      letter-spacing: 0;
      color: ${c.text.primary.$value};
    }
    .gv-wordmark span {
      background: ${grad};
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .gv-eyebrow {
      font-family: 'JetBrains Mono NL', monospace;
      font-size: 11px;
      font-weight: 600;
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: #67e8f9;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(6, 182, 212, 0.14);
      border: 1px solid rgba(6, 182, 212, 0.34);
    }
    .gv-title {
      font-family: 'Poppins', sans-serif;
      font-weight: 700;
      font-size: 28px;
      line-height: 1.16;
      letter-spacing: -0.02em;
      color: ${c.text.primary.$value};
    }
    .gv-subtitle {
      margin-top: 6px;
      font-size: 14.5px;
      line-height: 1.5;
      color: ${c.text.secondary.$value};
      max-width: 920px;
    }
    .gv-meta-col {
      display: flex;
      flex-direction: column;
      align-items: flex-end;
      gap: 8px;
      flex-shrink: 0;
    }
    .gv-version-pill {
      font-family: 'JetBrains Mono NL', monospace;
      font-size: 12px;
      font-weight: 600;
      color: #c4b5fd;
      padding: 5px 12px;
      border-radius: 999px;
      background: rgba(139, 92, 246, 0.16);
      border: 1px solid rgba(139, 92, 246, 0.38);
    }
    .gv-body {
      padding: 24px 28px;
    }
    .gv-footer {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 20px;
      padding: 13px 28px;
      border-top: 1px solid rgba(139, 149, 168, 0.16);
      background: rgba(9, 12, 17, 0.72);
      font-family: 'JetBrains Mono NL', monospace;
      font-size: 11px;
      color: ${c.text.muted.$value};
    }
    .gv-footer span:last-child {
      white-space: nowrap;
      flex-shrink: 0;
    }
    .gv-footer strong {
      color: ${c.text.secondary.$value};
      font-weight: 600;
    }
  `;
}

function renderArchitectureOrComponentsBody(spec: GvDiagramSpec): string {
  const layers = spec.layers ?? [];
  const flows = spec.flows ?? [];

  const layerBlocks = layers
    .map((layer) => {
      const style = ACCENT_STYLES[layer.accent ?? 'neutral'];
      const cols = Math.min(Math.max(layer.nodes.length, 1), 4);
      const cards = layer.nodes
        .map((node) => {
          const nStyle = ACCENT_STYLES[node.accent ?? layer.accent ?? 'neutral'];
          const metaHtml = (node.meta ?? [])
            .map((m) => `<span class="gv-node-chip">${escapeHtml(m)}</span>`)
            .join('');
          return `
            <div class="gv-node" style="border-color:${nStyle.border}; background:${nStyle.bg};">
              <div class="gv-node-top">
                <span class="gv-node-dot" style="background:${nStyle.dot};"></span>
                <span class="gv-node-title">${escapeHtml(node.title)}</span>
                ${
                  node.badge
                    ? `<span class="gv-node-badge" style="background:${nStyle.pillBg}; color:${nStyle.pillText};">${escapeHtml(node.badge)}</span>`
                    : ''
                }
              </div>
              ${node.subtitle ? `<p class="gv-node-sub">${escapeHtml(node.subtitle)}</p>` : ''}
              ${metaHtml ? `<div class="gv-node-meta">${metaHtml}</div>` : ''}
            </div>
          `;
        })
        .join('\n');

      return `
        <section class="gv-layer" style="border-color:${style.border};">
          <div class="gv-layer-head">
            <span class="gv-layer-label" style="color:${style.pillText};">${escapeHtml(layer.label)}</span>
            ${layer.tag ? `<span class="gv-layer-tag" style="background:${style.pillBg}; color:${style.pillText};">${escapeHtml(layer.tag)}</span>` : ''}
          </div>
          <div class="gv-node-grid" style="grid-template-columns: repeat(${cols}, minmax(0, 1fr));">
            ${cards}
          </div>
        </section>
      `;
    })
    .join('\n<div class="gv-layer-arrow">↓</div>\n');

  const flowLegend =
    flows.length > 0
      ? `
        <section class="gv-flows">
          <div class="gv-flows-title">CONEXIONES Y CONTRATOS CLAVE</div>
          <div class="gv-flows-grid">
            ${flows
              .map((f) => {
                const st = ACCENT_STYLES[f.accent ?? 'cyan'];
                return `
                  <div class="gv-flow-item" style="border-left: 3px solid ${st.stroke};">
                    <span class="gv-flow-end">${escapeHtml(f.from)}</span>
                    <span class="gv-flow-arrow" style="color:${st.pillText};">${f.dashed ? '⇢' : '→'}</span>
                    <span class="gv-flow-end">${escapeHtml(f.to)}</span>
                    ${f.label ? `<span class="gv-flow-label">${escapeHtml(f.label)}</span>` : ''}
                  </div>
                `;
              })
              .join('')}
          </div>
        </section>
      `
      : '';

  return `
    <style>
      .gv-layer {
        border-radius: 14px;
        border: 1px solid rgba(139, 149, 168, 0.26);
        background: rgba(21, 25, 33, 0.72);
        padding: 16px 18px;
      }
      .gv-layer-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        margin-bottom: 12px;
      }
      .gv-layer-label {
        font-family: 'Poppins', sans-serif;
        font-weight: 600;
        font-size: 13.5px;
        letter-spacing: 0.04em;
        text-transform: uppercase;
      }
      .gv-layer-tag {
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 11px;
        font-weight: 500;
        padding: 3px 9px;
        border-radius: 999px;
      }
      .gv-node-grid {
        display: grid;
        gap: 12px;
      }
      .gv-node {
        border-radius: 10px;
        border: 1px solid rgba(139, 149, 168, 0.25);
        padding: 13px 14px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        box-shadow: 0 4px 14px rgba(0, 0, 0, 0.28);
      }
      .gv-node-top {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .gv-node-dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        flex-shrink: 0;
      }
      .gv-node-title {
        font-family: 'Poppins', sans-serif;
        font-weight: 600;
        font-size: 14.5px;
        color: #e8eef4;
      }
      .gv-node-badge {
        margin-left: auto;
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 10.5px;
        font-weight: 600;
        padding: 2px 7px;
        border-radius: 6px;
        white-space: nowrap;
      }
      .gv-node-sub {
        font-size: 12.5px;
        line-height: 1.45;
        color: #c4cdd8;
      }
      .gv-node-meta {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        margin-top: 2px;
      }
      .gv-node-chip {
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 10.5px;
        color: #9fb0c7;
        background: rgba(9, 12, 17, 0.78);
        border: 1px solid rgba(139, 149, 168, 0.22);
        border-radius: 6px;
        padding: 2px 7px;
      }
      .gv-layer-arrow {
        text-align: center;
        font-size: 18px;
        line-height: 1;
        color: #06B6D4;
        padding: 7px 0;
        font-weight: 700;
      }
      .gv-flows {
        margin-top: 18px;
        padding: 14px 16px;
        border-radius: 12px;
        background: rgba(9, 12, 17, 0.68);
        border: 1px solid rgba(139, 149, 168, 0.2);
      }
      .gv-flows-title {
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 10.5px;
        letter-spacing: 0.14em;
        color: #8b95a8;
        margin-bottom: 10px;
      }
      .gv-flows-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 8px 14px;
      }
      .gv-flow-item {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px 10px;
        border-radius: 8px;
        background: rgba(26, 31, 42, 0.64);
        font-size: 12px;
      }
      .gv-flow-end {
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 11.5px;
        color: #e8eef4;
        font-weight: 600;
      }
      .gv-flow-arrow { font-weight: 700; }
      .gv-flow-label {
        color: #c4cdd8;
        margin-left: 4px;
      }
    </style>
    ${layerBlocks}
    ${flowLegend}
  `;
}

function renderSequenceBody(spec: GvDiagramSpec): string {
  const actors = spec.actors ?? [];
  const steps = spec.steps ?? [];
  const innerWidth = (spec.width ?? 1360) - 112;
  const count = Math.max(actors.length, 1);
  const colWidth = innerWidth / count;
  const actorIndex = new Map(actors.map((a, idx) => [a.id, idx]));

  const rowHeight = 68;
  const topY = 20;
  const svgHeight = Math.max(steps.length * rowHeight + 48, 180);

  const lifelines = actors
    .map((actor, idx) => {
      const x = Math.round(colWidth * idx + colWidth / 2);
      const st = ACCENT_STYLES[actor.accent ?? 'cyan'];
      return `<line x1="${x}" y1="0" x2="${x}" y2="${svgHeight}" stroke="${st.border}" stroke-width="2" stroke-dasharray="6 6" />`;
    })
    .join('\n');

  const arrows = steps
    .map((step, i) => {
      const fromIdx = actorIndex.get(step.from) ?? 0;
      const toIdx = actorIndex.get(step.to) ?? 0;
      const x1 = Math.round(colWidth * fromIdx + colWidth / 2);
      const x2 = Math.round(colWidth * toIdx + colWidth / 2);
      const y = topY + i * rowHeight + 34;
      const st = ACCENT_STYLES[step.accent ?? 'cyan'];
      const dash = step.dashed ? ' stroke-dasharray="7 5"' : '';
      const dir = x2 >= x1 ? 1 : -1;
      const num = String(i + 1).padStart(2, '0');

      if (fromIdx === toIdx) {
        const loopW = 72;
        const boxW = Math.max(
          `${num}. ${step.label}`.length * 7.6 + 32,
          (step.detail?.length ?? 0) * 6.7 + 32,
          300,
        );
        return `
          <g>
            <path d="M ${x1} ${y - 12} H ${x1 + loopW} V ${y + 12} H ${x1 + 8}" fill="none" stroke="${st.stroke}" stroke-width="2.4"${dash} />
            <polygon points="${x1},${y + 12} ${x1 + 10},${y + 6} ${x1 + 10},${y + 18}" fill="${st.stroke}" />
            <rect x="${x1 + loopW + 10}" y="${y - 20}" width="${boxW}" height="40" rx="8" fill="rgba(15,20,34,0.94)" stroke="${st.border}" />
            <text x="${x1 + loopW + 22}" y="${y - 3}" fill="#e8eef4" font-family="Inter, sans-serif" font-size="12.5" font-weight="600">${num}. ${escapeHtml(step.label)}</text>
            ${step.detail ? `<text x="${x1 + loopW + 22}" y="${y + 13}" fill="#9fb0c7" font-family="JetBrains Mono NL, monospace" font-size="10.5">${escapeHtml(step.detail)}</text>` : ''}
          </g>
        `;
      }

      const endX = x2 - dir * 10;
      const midX = Math.round((x1 + x2) / 2);
      const labelText = `${num}. ${step.label}`;
      const pillW = Math.min(Math.max(labelText.length * 7.8 + 28, 190), innerWidth - 40);
      const pillX = Math.max(12, Math.min(midX - pillW / 2, innerWidth - pillW - 12));
      const textX = pillX + pillW / 2;

      return `
        <g>
          <circle cx="${x1}" cy="${y}" r="4.5" fill="${st.stroke}" />
          <line x1="${x1}" y1="${y}" x2="${endX}" y2="${y}" stroke="${st.stroke}" stroke-width="2.4"${dash} />
          <polygon points="${x2},${y} ${x2 - dir * 11},${y - 6} ${x2 - dir * 11},${y + 6}" fill="${st.stroke}" />
          <rect x="${pillX}" y="${y - 28}" width="${pillW}" height="24" rx="6" fill="rgba(11,16,32,0.96)" stroke="${st.border}" />
          <text x="${textX}" y="${y - 12}" text-anchor="middle" fill="#e8eef4" font-family="Inter, sans-serif" font-size="12" font-weight="600">${escapeHtml(labelText)}</text>
          ${
            step.detail
              ? `<text x="${textX}" y="${y + 17}" text-anchor="middle" fill="#9fb0c7" font-family="JetBrains Mono NL, monospace" font-size="10.5">${escapeHtml(step.detail)}</text>`
              : ''
          }
        </g>
      `;
    })
    .join('\n');

  const actorCards = actors
    .map((actor) => {
      const st = ACCENT_STYLES[actor.accent ?? 'cyan'];
      return `
        <div class="gv-actor" style="border-color:${st.border}; background:${st.bg};">
          <div class="gv-actor-name">${escapeHtml(actor.label)}</div>
          ${actor.role ? `<div class="gv-actor-role" style="color:${st.pillText};">${escapeHtml(actor.role)}</div>` : ''}
        </div>
      `;
    })
    .join('');

  return `
    <style>
      .gv-actors {
        display: grid;
        grid-template-columns: repeat(${count}, minmax(0, 1fr));
        gap: 14px;
        margin-bottom: 6px;
      }
      .gv-actor {
        text-align: center;
        padding: 12px 10px;
        border-radius: 12px;
        border: 1px solid rgba(6, 182, 212, 0.45);
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.32);
      }
      .gv-actor-name {
        font-family: 'Poppins', sans-serif;
        font-weight: 600;
        font-size: 14px;
        color: #e8eef4;
      }
      .gv-actor-role {
        margin-top: 3px;
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 10.5px;
      }
      .gv-seq-svg {
        display: block;
        width: 100%;
        height: auto;
      }
    </style>
    <div class="gv-actors">${actorCards}</div>
    <svg class="gv-seq-svg" viewBox="0 0 ${innerWidth} ${svgHeight}" xmlns="http://www.w3.org/2000/svg">
      ${lifelines}
      ${arrows}
    </svg>
  `;
}

function renderPipelineBody(spec: GvDiagramSpec): string {
  const stages = spec.stages ?? [];
  const cols = Math.min(Math.max(stages.length, 1), 4);
  const cards = stages
    .map((stage, idx) => {
      const st = ACCENT_STYLES[stage.accent ?? 'cyan'];
      const items = stage.items
        .map((it) => `<li><span style="color:${st.dot};">▸</span> ${escapeHtml(it)}</li>`)
        .join('');
      return `
        <div class="gv-stage" style="border-color:${st.border}; background:${st.bg};">
          <div class="gv-stage-head">
            <span class="gv-stage-num" style="background:${st.pillBg}; color:${st.pillText};">${escapeHtml(stage.step)}</span>
            ${idx < stages.length - 1 ? `<span class="gv-stage-next" style="color:${st.pillText};">→</span>` : ''}
          </div>
          <div class="gv-stage-title">${escapeHtml(stage.title)}</div>
          <p class="gv-stage-sub">${escapeHtml(stage.subtitle)}</p>
          ${stage.command ? `<div class="gv-stage-cmd">${escapeHtml(stage.command)}</div>` : ''}
          <ul class="gv-stage-list">${items}</ul>
        </div>
      `;
    })
    .join('');

  return `
    <style>
      .gv-pipeline-grid {
        display: grid;
        grid-template-columns: repeat(${cols}, minmax(0, 1fr));
        gap: 14px;
      }
      .gv-stage {
        border-radius: 14px;
        border: 1px solid rgba(6, 182, 212, 0.4);
        padding: 16px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.34);
      }
      .gv-stage-head {
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      .gv-stage-num {
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 11px;
        font-weight: 700;
        padding: 3px 9px;
        border-radius: 999px;
      }
      .gv-stage-next {
        font-size: 18px;
        font-weight: 700;
      }
      .gv-stage-title {
        font-family: 'Poppins', sans-serif;
        font-weight: 700;
        font-size: 16px;
        color: #e8eef4;
      }
      .gv-stage-sub {
        font-size: 12.5px;
        line-height: 1.45;
        color: #c4cdd8;
      }
      .gv-stage-cmd {
        font-family: 'JetBrains Mono NL', monospace;
        font-size: 11px;
        color: #67e8f9;
        background: rgba(9, 12, 17, 0.85);
        border: 1px solid rgba(6, 182, 212, 0.28);
        border-radius: 8px;
        padding: 7px 9px;
        word-break: break-word;
      }
      .gv-stage-list {
        list-style: none;
        display: flex;
        flex-direction: column;
        gap: 5px;
        margin-top: 2px;
        font-size: 12px;
        line-height: 1.4;
        color: #c4cdd8;
      }
    </style>
    <div class="gv-pipeline-grid">${cards}</div>
  `;
}

export function buildDiagramHtml(
  spec: GvDiagramSpec,
  sourceRel: string,
  brand: BrandAssetsBundle,
): string {
  const width = spec.width ?? 1360;
  let body = '';
  if (spec.kind === 'sequence') {
    body = renderSequenceBody(spec);
  } else if (spec.kind === 'pipeline') {
    body = renderPipelineBody(spec);
  } else {
    body = renderArchitectureOrComponentsBody(spec);
  }

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <style>${basePlateStyles(brand, width)}</style>
</head>
<body>
  <div class="gv-canvas" id="gv-capture">
    <div class="gv-frame">
      <div class="gv-top-ribbon"></div>
      <header class="gv-header">
        <div>
          <div class="gv-brand-row">
            ${brand.logoSvgDataUri ? `<img class="gv-logo" src="${brand.logoSvgDataUri}" alt="GentleVanguard" />` : ''}
            <span class="gv-wordmark">Gentle<span>Vanguard</span></span>
            <span class="gv-eyebrow">${escapeHtml(spec.category)}</span>
          </div>
          <h1 class="gv-title">${escapeHtml(spec.title)}</h1>
          <p class="gv-subtitle">${escapeHtml(spec.subtitle)}</p>
        </div>
        <div class="gv-meta-col">
          <span class="gv-version-pill">${escapeHtml(spec.version)}</span>
        </div>
      </header>
      <main class="gv-body">${body}</main>
      <footer class="gv-footer">
        <span><strong>GentleVanguard</strong> · Canon Visual v${escapeHtml(brand.tokens.version)} · ${escapeHtml(spec.footerNote ?? 'Diagrama compilado desde fuente declarativa')}</span>
        <span>source: ${escapeHtml(sourceRel)}</span>
      </footer>
    </div>
  </div>
</body>
</html>`;
}

export function buildCoverFrameHtml(
  artDataUri: string,
  options: { title: string; subtitle?: string; badge?: string; version?: string; width?: number },
  brand: BrandAssetsBundle,
): string {
  const width = options.width ?? 1360;
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <style>
    ${basePlateStyles(brand, width)}
    .gv-cover-media {
      position: relative;
      width: 100%;
      aspect-ratio: 16 / 9;
      overflow: hidden;
      background: #090C11;
    }
    .gv-cover-media img {
      width: 100%;
      height: 100%;
      object-fit: cover;
      display: block;
    }
    .gv-cover-scrim {
      position: absolute;
      inset: 0;
      background: linear-gradient(180deg, rgba(11,16,32,0.18) 0%, rgba(11,16,32,0.28) 52%, rgba(11,16,32,0.92) 100%);
    }
    .gv-cover-overlay {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 26px 32px;
    }
    .gv-cover-top {
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .gv-cover-brand-pill {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      padding: 8px 14px;
      border-radius: 999px;
      background: rgba(11, 16, 32, 0.76);
      border: 1px solid rgba(167, 139, 250, 0.34);
    }
    .gv-cover-title {
      font-family: 'Poppins', sans-serif;
      font-weight: 700;
      font-size: 40px;
      line-height: 1.08;
      letter-spacing: -0.025em;
      color: #e8eef4;
      text-shadow: 0 4px 20px rgba(0,0,0,0.6);
    }
    .gv-cover-sub {
      margin-top: 8px;
      font-size: 16.5px;
      color: #c4cdd8;
      max-width: 860px;
    }
  </style>
</head>
<body>
  <div class="gv-canvas" id="gv-capture">
    <div class="gv-frame">
      <div class="gv-top-ribbon"></div>
      <div class="gv-cover-media">
        <img src="${artDataUri}" alt="${escapeHtml(options.title)}" />
        <div class="gv-cover-scrim"></div>
        <div class="gv-cover-overlay">
          <div class="gv-cover-top">
            <div class="gv-cover-brand-pill">
              ${brand.logoSvgDataUri ? `<img class="gv-logo" src="${brand.logoSvgDataUri}" alt="GentleVanguard" />` : ''}
              <span class="gv-wordmark">Gentle<span>Vanguard</span></span>
            </div>
            <div style="display:flex; gap:10px;">
              ${options.badge ? `<span class="gv-eyebrow">${escapeHtml(options.badge)}</span>` : ''}
              ${options.version ? `<span class="gv-version-pill">${escapeHtml(options.version)}</span>` : ''}
            </div>
          </div>
          <div>
            <h1 class="gv-cover-title">${escapeHtml(options.title)}</h1>
            ${options.subtitle ? `<p class="gv-cover-sub">${escapeHtml(options.subtitle)}</p>` : ''}
          </div>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

export function buildScreenshotFrameHtml(
  shotDataUri: string,
  options: { title: string; url?: string; badge?: string; width?: number },
  brand: BrandAssetsBundle,
): string {
  const width = options.width ?? 1360;
  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <style>
    ${basePlateStyles(brand, width)}
    .gv-win-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 12px 18px;
      background: rgba(9, 12, 17, 0.92);
      border-bottom: 1px solid rgba(139, 149, 168, 0.2);
    }
    .gv-win-dots {
      display: flex;
      gap: 7px;
      align-items: center;
    }
    .gv-win-dots span {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      background: rgba(139, 149, 168, 0.35);
    }
    .gv-win-url {
      font-family: 'JetBrains Mono NL', monospace;
      font-size: 11.5px;
      color: #c4cdd8;
      background: rgba(26, 31, 42, 0.85);
      border: 1px solid rgba(139, 149, 168, 0.24);
      padding: 4px 14px;
      border-radius: 999px;
    }
    .gv-shot-img {
      display: block;
      width: 100%;
      height: auto;
      background: #090C11;
    }
  </style>
</head>
<body>
  <div class="gv-canvas" id="gv-capture">
    <div class="gv-frame">
      <div class="gv-top-ribbon"></div>
      <div class="gv-win-bar">
        <div class="gv-win-dots">
          <span style="background:#ee6d75;"></span>
          <span style="background:#f4bb4f;"></span>
          <span style="background:#4ade80;"></span>
          <span style="width:auto; height:auto; background:none; margin-left:8px; font-family:'Poppins',sans-serif; font-weight:600; font-size:13px; color:#e8eef4;">${escapeHtml(options.title)}</span>
        </div>
        ${options.url ? `<span class="gv-win-url">${escapeHtml(options.url)}</span>` : ''}
        <div style="display:flex; align-items:center; gap:8px;">
          ${options.badge ? `<span class="gv-eyebrow">${escapeHtml(options.badge)}</span>` : ''}
          ${brand.logoSvgDataUri ? `<img class="gv-logo" style="width:26px;height:26px;" src="${brand.logoSvgDataUri}" alt="GV" />` : ''}
        </div>
      </div>
      <img class="gv-shot-img" src="${shotDataUri}" alt="${escapeHtml(options.title)}" />
    </div>
  </div>
</body>
</html>`;
}

function renderRepoEmblemSvg(emblem: RepoCoverEmblem): string {
  const defs = `
    <defs>
      <linearGradient id="gv-em-grad" gradientUnits="userSpaceOnUse" x1="30" y1="240" x2="310" y2="30">
        <stop offset="0%" stop-color="#6E4DEB"/>
        <stop offset="52%" stop-color="#7B63E8"/>
        <stop offset="100%" stop-color="#06B6D4"/>
      </linearGradient>
      <linearGradient id="gv-em-grad-v" gradientUnits="userSpaceOnUse" x1="170" y1="30" x2="170" y2="240">
        <stop offset="0%" stop-color="#06B6D4"/>
        <stop offset="52%" stop-color="#7B63E8"/>
        <stop offset="100%" stop-color="#6E4DEB"/>
      </linearGradient>
      <linearGradient id="gv-em-fill" x1="0%" y1="0%" x2="100%" y2="100%">
        <stop offset="0%" stop-color="#1a1f2a"/>
        <stop offset="100%" stop-color="#111625"/>
      </linearGradient>
      <radialGradient id="gv-em-halo" cx="50%" cy="50%" r="52%">
        <stop offset="0%" stop-color="#06B6D4" stop-opacity="0.22"/>
        <stop offset="55%" stop-color="#8B5CF6" stop-opacity="0.12"/>
        <stop offset="100%" stop-color="#0B1020" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <circle cx="170" cy="135" r="122" fill="url(#gv-em-halo)" />
  `;

  let inner = '';
  switch (emblem) {
    case 'stack-core': {
      const nodes = [
        { x: 170, y: 36, c: '#06B6D4' },
        { x: 266, y: 86, c: '#7B63E8' },
        { x: 266, y: 184, c: '#06B6D4' },
        { x: 170, y: 234, c: '#8B5CF6' },
        { x: 74, y: 184, c: '#06B6D4' },
        { x: 74, y: 86, c: '#6E4DEB' },
      ];
      const spokes = nodes
        .map(
          (n) =>
            `<line x1="170" y1="135" x2="${n.x}" y2="${n.y}" stroke="url(#gv-em-grad)" stroke-width="2.4" stroke-opacity="0.72" />`,
        )
        .join('');
      const ring = `
        <polygon points="170,36 266,86 266,184 170,234 74,184 74,86" fill="none" stroke="rgba(167,139,250,0.32)" stroke-width="1.8" stroke-dasharray="6 6" />
        <circle cx="170" cy="135" r="78" fill="none" stroke="rgba(6,182,212,0.22)" stroke-width="1.5" />
      `;
      const outerNodes = nodes
        .map(
          (n) => `
            <rect x="${n.x - 16}" y="${n.y - 16}" width="32" height="32" rx="10" fill="url(#gv-em-fill)" stroke="${n.c}" stroke-width="2" />
            <circle cx="${n.x}" cy="${n.y}" r="5" fill="${n.c}" />
          `,
        )
        .join('');
      inner = `
        ${ring}
        ${spokes}
        ${outerNodes}
        <polygon points="170,92 208,114 208,156 170,178 132,156 132,114" fill="#0B1020" stroke="url(#gv-em-grad)" stroke-width="3.2" />
        <polygon points="170,108 194,122 194,148 170,162 146,148 146,122" fill="rgba(6,182,212,0.14)" stroke="#67e8f9" stroke-width="1.8" />
        <circle cx="170" cy="135" r="8" fill="url(#gv-em-grad)" />
      `;
      break;
    }
    case 'stack-public': {
      inner = `
        <circle cx="170" cy="135" r="102" fill="none" stroke="rgba(167,139,250,0.26)" stroke-width="1.8" stroke-dasharray="7 6" />
        <path d="M 170 42 L 248 84 L 248 176 L 170 218 L 92 176 L 92 84 Z" fill="url(#gv-em-fill)" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linejoin="round" />
        <path d="M 92 84 L 170 126 L 248 84" fill="none" stroke="url(#gv-em-grad)" stroke-width="2.6" stroke-linejoin="round" />
        <line x1="170" y1="126" x2="170" y2="218" stroke="url(#gv-em-grad-v)" stroke-width="2.6" />
        <path d="M 134 104 L 170 84 L 206 104" fill="none" stroke="#67e8f9" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
        <circle cx="170" cy="42" r="6" fill="#06B6D4" />
        <circle cx="248" cy="84" r="6" fill="#7B63E8" />
        <circle cx="92" cy="84" r="6" fill="#6E4DEB" />
        <rect x="206" y="168" width="84" height="36" rx="18" fill="#0B1020" stroke="#4ade80" stroke-width="2.2" />
        <path d="M 224 186 L 232 194 L 247 178" fill="none" stroke="#4ade80" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" />
        <text x="255" y="191" fill="#86efac" font-family="'JetBrains Mono NL', monospace" font-size="12" font-weight="600">MIT</text>
      `;
      break;
    }
    case 'music': {
      const heights = [
        20, 32, 24, 52, 74, 44, 34, 66, 92, 134, 152, 114, 56, 82, 94, 62, 48, 128, 162, 144, 106,
        40, 86, 68, 52, 120, 136, 92, 64, 42, 28,
      ];
      const barW = 5;
      const gap = 4.6;
      const totalW = heights.length * barW + (heights.length - 1) * gap;
      const startX = (340 - totalW) / 2;
      const centerY = 122;
      const bars = heights
        .map((h, i) => {
          const x = (startX + i * (barW + gap)).toFixed(1);
          const y = (centerY - h / 2).toFixed(1);
          return `<rect x="${x}" y="${y}" width="${barW}" height="${h}" rx="2.5" fill="url(#gv-em-grad)" />`;
        })
        .join('');
      inner = `
        <rect x="24" y="28" width="292" height="214" rx="18" fill="rgba(15,20,34,0.68)" stroke="rgba(167,139,250,0.24)" stroke-width="1.5" />
        ${bars}
        <line x1="48" y1="216" x2="292" y2="216" stroke="rgba(139,149,168,0.34)" stroke-width="4" stroke-linecap="round" />
        <line x1="48" y1="216" x2="156" y2="216" stroke="url(#gv-em-grad)" stroke-width="4" stroke-linecap="round" />
        <circle cx="156" cy="216" r="7" fill="#06B6D4" stroke="#0B1020" stroke-width="2.5" />
      `;
      break;
    }
    case 'agenda': {
      const days = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
      const cellW = 34;
      const cellH = 34;
      const gap = 6;
      const startX = 33;
      const headers = days
        .map(
          (d, i) =>
            `<text x="${startX + i * (cellW + gap) + cellW / 2}" y="58" text-anchor="middle" fill="#8b95a8" font-family="'JetBrains Mono NL', monospace" font-size="11.5" font-weight="600">${d}</text>`,
        )
        .join('');
      const cells: string[] = [];
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 7; col += 1) {
          const day = row * 7 + col + 1;
          if (row === 2 && col >= 2 && col <= 4) continue;
          const x = startX + col * (cellW + gap);
          const y = 72 + row * (cellH + 10);
          const isActive = day === 10;
          const fill = isActive ? '#06B6D4' : '#1a1f2a';
          const stroke = isActive ? '#67e8f9' : 'rgba(139,149,168,0.26)';
          const textFill = isActive ? '#052f36' : '#e8eef4';
          cells.push(`
            <rect x="${x}" y="${y}" width="${cellW}" height="${cellH}" rx="9" fill="${fill}" stroke="${stroke}" stroke-width="1.5" />
            <text x="${x + cellW / 2}" y="${y + 22}" text-anchor="middle" fill="${textFill}" font-family="'Inter', sans-serif" font-size="13" font-weight="${isActive ? '700' : '500'}">${day}</text>
          `);
        }
      }
      const spanX = startX + 2 * (cellW + gap);
      const spanW = 3 * cellW + 2 * gap;
      const spanY = 72 + 2 * (cellH + 10);
      inner = `
        <rect x="20" y="28" width="300" height="214" rx="18" fill="rgba(15,20,34,0.72)" stroke="rgba(167,139,250,0.28)" stroke-width="1.6" />
        ${headers}
        ${cells.join('')}
        <rect x="${spanX}" y="${spanY}" width="${spanW}" height="${cellH}" rx="9" fill="url(#gv-em-grad)" />
        <text x="${spanX + spanW / 2}" y="${spanY + 21.5}" text-anchor="middle" fill="#e8eef4" font-family="'JetBrains Mono NL', monospace" font-size="11.5" font-weight="600">15:30 · Turno</text>
        <rect x="33" y="210" width="132" height="14" rx="7" fill="rgba(6,182,212,0.16)" stroke="rgba(6,182,212,0.34)" stroke-width="1" />
        <rect x="175" y="210" width="132" height="14" rx="7" fill="rgba(139,92,246,0.16)" stroke="rgba(139,92,246,0.34)" stroke-width="1" />
      `;
      break;
    }
    case 'deck': {
      const tile = 62;
      const gap = 12;
      const startX = 28;
      const startY = 66;
      const tiles: Array<{ row: number; col: number; accent: string; icon: string }> = [
        {
          row: 0,
          col: 0,
          accent: '#06B6D4',
          icon: '<polygon points="24,19 43,31 24,43" fill="none" stroke="#67e8f9" stroke-width="2.6" stroke-linejoin="round" />',
        },
        {
          row: 0,
          col: 1,
          accent: '#8B5CF6',
          icon: '<rect x="19" y="19" width="24" height="17" rx="3" fill="none" stroke="#c4b5fd" stroke-width="2.4" /><line x1="25" y1="42" x2="37" y2="42" stroke="#c4b5fd" stroke-width="2.4" stroke-linecap="round" /><line x1="31" y1="36" x2="31" y2="42" stroke="#c4b5fd" stroke-width="2.4" />',
        },
        {
          row: 0,
          col: 2,
          accent: '#06B6D4',
          icon: '<path d="M 26 40 V 22 L 42 19 V 37" fill="none" stroke="#67e8f9" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" /><circle cx="22.5" cy="40" r="3.5" fill="none" stroke="#67e8f9" stroke-width="2.4" /><circle cx="38.5" cy="37" r="3.5" fill="none" stroke="#67e8f9" stroke-width="2.4" />',
        },
        {
          row: 0,
          col: 3,
          accent: '#8B5CF6',
          icon: '<path d="M 18 23 H 27 L 30 27 H 44 V 41 H 18 Z" fill="none" stroke="#c4b5fd" stroke-width="2.4" stroke-linejoin="round" />',
        },
        {
          row: 1,
          col: 0,
          accent: '#06B6D4',
          icon: '<line x1="22" y1="25" x2="22" y2="37" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round" /><line x1="28" y1="19" x2="28" y2="43" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round" /><line x1="34" y1="23" x2="34" y2="39" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round" /><line x1="40" y1="27" x2="40" y2="35" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round" />',
        },
        {
          row: 1,
          col: 1,
          accent: '#8B5CF6',
          icon: '<rect x="19" y="19" width="9" height="9" rx="2" fill="none" stroke="#c4b5fd" stroke-width="2.3" /><rect x="34" y="19" width="9" height="9" rx="2" fill="none" stroke="#c4b5fd" stroke-width="2.3" /><rect x="19" y="34" width="9" height="9" rx="2" fill="none" stroke="#c4b5fd" stroke-width="2.3" /><rect x="34" y="34" width="9" height="9" rx="2" fill="none" stroke="#c4b5fd" stroke-width="2.3" />',
        },
        {
          row: 1,
          col: 2,
          accent: '#06B6D4',
          icon: '<line x1="19" y1="31" x2="42" y2="31" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round" /><polyline points="34,23 42,31 34,39" fill="none" stroke="#67e8f9" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" />',
        },
        {
          row: 1,
          col: 3,
          accent: '#8B5CF6',
          icon: '<line x1="26" y1="21" x2="26" y2="41" stroke="#c4b5fd" stroke-width="3" stroke-linecap="round" /><line x1="36" y1="21" x2="36" y2="41" stroke="#c4b5fd" stroke-width="3" stroke-linecap="round" />',
        },
      ];
      const rendered = tiles
        .map((t) => {
          const x = startX + t.col * (tile + gap);
          const y = startY + t.row * (tile + gap);
          return `
            <g transform="translate(${x} ${y})">
              <rect width="${tile}" height="${tile}" rx="14" fill="url(#gv-em-fill)" stroke="${t.accent}" stroke-opacity="0.72" stroke-width="2" />
              ${t.icon}
            </g>
          `;
        })
        .join('');
      inner = `
        <rect x="16" y="42" width="308" height="186" rx="20" fill="rgba(15,20,34,0.68)" stroke="rgba(167,139,250,0.26)" stroke-width="1.6" />
        ${rendered}
      `;
      break;
    }
    case 'voice-studio': {
      const leftWaves = [22, 42, 68, 102, 76, 52, 30];
      const rightWaves = [30, 52, 76, 102, 68, 42, 22];
      const drawWaves = (arr: number[], startX: number) =>
        arr
          .map((h, i) => {
            const x = startX + i * 10;
            const y = 135 - h / 2;
            return `<rect x="${x}" y="${y}" width="4.5" height="${h}" rx="2.25" fill="url(#gv-em-grad)" opacity="0.92" />`;
          })
          .join('');
      inner = `
        ${drawWaves(leftWaves, 34)}
        ${drawWaves(rightWaves, 240)}
        <rect x="142" y="48" width="56" height="106" rx="28" fill="url(#gv-em-fill)" stroke="url(#gv-em-grad)" stroke-width="4" />
        <line x1="144" y1="84" x2="158" y2="84" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linecap="round" />
        <line x1="144" y1="100" x2="158" y2="100" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linecap="round" />
        <line x1="144" y1="116" x2="158" y2="116" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linecap="round" />
        <line x1="182" y1="84" x2="196" y2="84" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linecap="round" />
        <line x1="182" y1="100" x2="196" y2="100" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linecap="round" />
        <line x1="182" y1="116" x2="196" y2="116" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linecap="round" />
        <path d="M 122 126 A 48 48 0 0 0 218 126" fill="none" stroke="url(#gv-em-grad)" stroke-width="4" stroke-linecap="round" />
        <line x1="170" y1="174" x2="170" y2="212" stroke="url(#gv-em-grad-v)" stroke-width="4" stroke-linecap="round" />
        <line x1="142" y1="212" x2="198" y2="212" stroke="url(#gv-em-grad)" stroke-width="4" stroke-linecap="round" />
      `;
      break;
    }
    case 'connect': {
      inner = `
        <circle cx="170" cy="135" r="98" fill="none" stroke="rgba(6,182,212,0.34)" stroke-width="2" stroke-dasharray="6 7" />
        <path d="M 176 28 A 108 108 0 0 1 274 106" fill="none" stroke="url(#gv-em-grad)" stroke-width="2.6" stroke-linecap="round" />
        <path d="M 66 164 A 108 108 0 0 0 164 242" fill="none" stroke="url(#gv-em-grad)" stroke-width="2.6" stroke-linecap="round" />
        <circle cx="248" cy="64" r="7" fill="#0B1020" stroke="#06B6D4" stroke-width="2.8" />
        <circle cx="92" cy="206" r="7" fill="#0B1020" stroke="#8B5CF6" stroke-width="2.8" />
        <circle cx="252" cy="196" r="5" fill="#7B63E8" />
        <path d="M 152 110 H 246 Q 258 110 258 122 V 176 Q 258 188 246 188 H 232 L 222 204 L 214 188 H 152 Q 140 188 140 176 V 122 Q 140 110 152 110 Z" fill="url(#gv-em-fill)" stroke="#8B5CF6" stroke-width="3.2" stroke-linejoin="round" />
        <path d="M 94 78 H 192 Q 204 78 204 90 V 144 Q 204 156 192 156 H 126 L 114 172 L 114 156 H 94 Q 82 156 82 144 V 90 Q 82 78 94 78 Z" fill="#0f1526" stroke="url(#gv-em-grad)" stroke-width="3.2" stroke-linejoin="round" />
        <line x1="104" y1="108" x2="174" y2="108" stroke="#67e8f9" stroke-width="3" stroke-linecap="round" />
        <line x1="104" y1="126" x2="152" y2="126" stroke="rgba(196,205,216,0.55)" stroke-width="3" stroke-linecap="round" />
      `;
      break;
    }
    case 'web-presence': {
      inner = `
        <rect x="26" y="34" width="288" height="202" rx="16" fill="url(#gv-em-fill)" stroke="url(#gv-em-grad)" stroke-width="2.6" />
        <line x1="26" y1="66" x2="314" y2="66" stroke="rgba(139,149,168,0.24)" stroke-width="1.5" />
        <circle cx="46" cy="50" r="4.5" fill="#ee6d75" />
        <circle cx="62" cy="50" r="4.5" fill="#f4bb4f" />
        <circle cx="78" cy="50" r="4.5" fill="#4ade80" />
        <rect x="104" y="42" width="142" height="16" rx="8" fill="#090C11" stroke="rgba(139,149,168,0.28)" stroke-width="1.2" />
        <text x="175" y="53.5" text-anchor="middle" fill="#67e8f9" font-family="'JetBrains Mono NL', monospace" font-size="9" font-weight="600">gentlevanguard.github.io</text>
        <rect x="44" y="84" width="128" height="84" rx="12" fill="#0B1020" stroke="rgba(6,182,212,0.42)" stroke-width="1.8" />
        <rect x="58" y="100" width="76" height="8" rx="4" fill="url(#gv-em-grad)" />
        <rect x="58" y="116" width="96" height="6" rx="3" fill="rgba(232,238,244,0.65)" />
        <rect x="58" y="128" width="80" height="6" rx="3" fill="rgba(196,205,216,0.38)" />
        <rect x="58" y="144" width="54" height="14" rx="7" fill="url(#gv-em-grad)" />
        <circle cx="242" cy="126" r="42" fill="#0B1020" stroke="url(#gv-em-grad)" stroke-width="2.4" />
        <ellipse cx="242" cy="126" rx="19" ry="42" fill="none" stroke="rgba(103,232,249,0.58)" stroke-width="1.6" />
        <line x1="200" y1="126" x2="284" y2="126" stroke="rgba(103,232,249,0.58)" stroke-width="1.6" />
        <path d="M 208 104 Q 242 114 276 104" fill="none" stroke="rgba(167,139,250,0.58)" stroke-width="1.5" />
        <path d="M 208 148 Q 242 138 276 148" fill="none" stroke="rgba(167,139,250,0.58)" stroke-width="1.5" />
        <rect x="44" y="182" width="78" height="36" rx="9" fill="#0B1020" stroke="rgba(6,182,212,0.34)" stroke-width="1.4" />
        <rect x="131" y="182" width="78" height="36" rx="9" fill="#0B1020" stroke="rgba(139,92,246,0.38)" stroke-width="1.4" />
        <rect x="218" y="182" width="78" height="36" rx="9" fill="#0B1020" stroke="rgba(74,222,128,0.34)" stroke-width="1.4" />
        <text x="83" y="204" text-anchor="middle" fill="#67e8f9" font-family="'JetBrains Mono NL', monospace" font-size="10.5" font-weight="600">WEB</text>
        <text x="170" y="204" text-anchor="middle" fill="#c4b5fd" font-family="'JetBrains Mono NL', monospace" font-size="10.5" font-weight="600">ACADEMY</text>
        <text x="257" y="204" text-anchor="middle" fill="#86efac" font-family="'JetBrains Mono NL', monospace" font-size="10.5" font-weight="600">ES·EN·PT</text>
      `;
      break;
    }
  }

  return `<svg class="gv-repo-emblem" viewBox="0 0 340 270" width="340" height="270" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${defs}${inner}</svg>`;
}

export function buildRepoCoverHtml(
  spec: RepoCoverSpec,
  brand: BrandAssetsBundle,
  dimensions: { width: number; height: number } = { width: 1360, height: 440 },
): string {
  const { width, height } = dimensions;
  const c = brand.tokens.color;
  const grad = brand.tokens.gradient.primary.$value;
  const frameHeight = height - 40;
  const bodyHeight = frameHeight - 4;
  const chipsHtml = spec.chips
    .map((chip) => `<span class="gv-repo-chip">${escapeHtml(chip)}</span>`)
    .join('');

  return `<!doctype html>
<html lang="es">
<head>
  <meta charset="utf-8" />
  <style>
    ${basePlateStyles(brand, width)}
    html, body {
      width: ${width}px;
      height: ${height}px;
      overflow: hidden;
    }
    .gv-canvas {
      width: ${width}px;
      height: ${height}px;
      padding: 20px;
    }
    .gv-frame {
      width: 100%;
      height: ${frameHeight}px;
      background: rgba(15, 20, 34, 0.92);
    }
    .gv-repo-grid {
      display: grid;
      grid-template-columns: 1fr 440px;
      height: ${bodyHeight}px;
    }
    .gv-repo-left {
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      padding: 34px 40px 30px;
      background: linear-gradient(180deg, rgba(26, 31, 42, 0.42) 0%, rgba(15, 20, 34, 0.08) 100%);
    }
    .gv-repo-brand {
      display: flex;
      align-items: center;
      gap: 11px;
    }
    .gv-repo-logo {
      width: 38px;
      height: 38px;
      object-fit: contain;
      display: block;
    }
    .gv-repo-wordmark {
      font-family: 'Poppins', sans-serif;
      font-weight: 700;
      font-size: 20px;
      line-height: 1;
      letter-spacing: 0;
      color: ${c.text.primary.$value};
    }
    .gv-repo-wordmark span {
      background: ${grad};
      -webkit-background-clip: text;
      -webkit-text-fill-color: transparent;
    }
    .gv-repo-sep {
      width: 1px;
      height: 18px;
      background: rgba(167, 139, 250, 0.32);
    }
    .gv-repo-copy {
      margin: auto 0;
      padding: 12px 0;
    }
    .gv-repo-title {
      font-family: 'Poppins', sans-serif;
      font-weight: 700;
      font-size: 52px;
      line-height: 1.05;
      letter-spacing: -0.025em;
      color: ${c.text.primary.$value};
    }
    .gv-repo-sub {
      margin-top: 12px;
      font-family: 'Inter', sans-serif;
      font-weight: 400;
      font-size: 19px;
      line-height: 1.46;
      color: ${c.text.secondary.$value};
      max-width: 720px;
    }
    .gv-repo-meta {
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 10px;
    }
    .gv-repo-chip {
      font-family: 'JetBrains Mono NL', monospace;
      font-size: 11.5px;
      font-weight: 500;
      color: #9fb0c7;
      background: rgba(9, 12, 17, 0.82);
      border: 1px solid rgba(139, 149, 168, 0.24);
      border-radius: 999px;
      padding: 5px 12px;
    }
    .gv-repo-stage {
      position: relative;
      display: flex;
      align-items: center;
      justify-content: center;
      border-left: 1px solid rgba(139, 149, 168, 0.16);
      background:
        radial-gradient(circle at 52% 46%, rgba(6, 182, 212, 0.14) 0%, rgba(110, 77, 235, 0.10) 48%, rgba(9, 12, 17, 0.56) 100%);
      overflow: hidden;
    }
    .gv-repo-stage::before {
      content: '';
      position: absolute;
      inset: 0;
      background-image:
        linear-gradient(rgba(139, 149, 168, 0.06) 1px, transparent 1px),
        linear-gradient(90deg, rgba(139, 149, 168, 0.06) 1px, transparent 1px);
      background-size: 28px 28px;
      pointer-events: none;
    }
    .gv-repo-emblem {
      position: relative;
      z-index: 1;
      display: block;
    }
  </style>
</head>
<body>
  <div class="gv-canvas" id="gv-capture">
    <div class="gv-frame">
      <div class="gv-top-ribbon"></div>
      <div class="gv-repo-grid">
        <div class="gv-repo-left">
          <div class="gv-repo-brand">
            ${brand.logoSvgDataUri ? `<img class="gv-repo-logo" src="${brand.logoSvgDataUri}" alt="GentleVanguard" />` : ''}
            <span class="gv-repo-wordmark">Gentle<span>Vanguard</span></span>
            <span class="gv-repo-sep"></span>
            <span class="gv-eyebrow">${escapeHtml(spec.category)}</span>
          </div>
          <div class="gv-repo-copy">
            <h1 class="gv-repo-title">${escapeHtml(spec.title)}</h1>
            <p class="gv-repo-sub">${escapeHtml(spec.subtitle)}</p>
          </div>
          <div class="gv-repo-meta">
            <span class="gv-version-pill">${escapeHtml(spec.version)}</span>
            ${chipsHtml}
          </div>
        </div>
        <div class="gv-repo-stage">
          ${renderRepoEmblemSvg(spec.emblem)}
        </div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

async function renderHtmlToPng(html: string, outputAbs: string, width: number): Promise<void> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({
      viewport: { width, height: 800 },
      deviceScaleFactor: 2,
    });
    await page.setContent(html, { waitUntil: 'load' });
    await page.evaluate(async () => {
      await document.fonts.ready;
    });
    const el = page.locator('#gv-capture');
    mkdirSync(dirname(outputAbs), { recursive: true });
    await el.screenshot({ path: outputAbs, type: 'png' });
  } finally {
    await browser.close();
  }
}

export async function renderDiagramBatch(
  root: string = process.cwd(),
  diagramsDirRel: string = DEFAULT_DIAGRAMS_DIR,
): Promise<VisualManifest> {
  const diagramsAbs = join(root, diagramsDirRel);
  if (!existsSync(diagramsAbs)) {
    throw new Error(`No existe el directorio de diagramas: ${diagramsDirRel}`);
  }

  const specFiles = readdirSync(diagramsAbs)
    .filter((f) => f.endsWith('.gv-diagram.json'))
    .sort();

  const brand = loadBrandAssets(root);
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });
  const entries: VisualManifestEntry[] = [];

  try {
    for (const file of specFiles) {
      const sourceAbs = join(diagramsAbs, file);
      const raw = readFileSync(sourceAbs, 'utf-8');
      const spec = JSON.parse(raw) as GvDiagramSpec;
      const width = spec.width ?? 1360;
      const sourceRel = toPosix(relative(root, sourceAbs));
      const outFilename = `${spec.id || basename(file, '.gv-diagram.json')}.png`;
      const outAbs = join(diagramsAbs, outFilename);
      const outRel = toPosix(relative(root, outAbs));

      const html = buildDiagramHtml(spec, sourceRel, brand);
      const page = await browser.newPage({
        viewport: { width, height: 800 },
        deviceScaleFactor: 2,
      });
      try {
        await page.setContent(html, { waitUntil: 'load' });
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await page.locator('#gv-capture').screenshot({ path: outAbs, type: 'png' });
      } finally {
        await page.close();
      }

      entries.push({
        id: spec.id,
        kind: spec.kind,
        title: spec.title,
        source: sourceRel,
        output: outRel,
        sourceSha256: sha256Text(raw),
        version: spec.version,
        width,
      });
    }
  } finally {
    await browser.close();
  }

  const manifest: VisualManifest = {
    canon: 'v2.0-APPLICATION-FINAL',
    tokensVersion: brand.tokens.version,
    entries,
  };
  writeFileSync(
    join(diagramsAbs, 'visual-manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  );
  return manifest;
}

export function checkVisualFreshness(
  root: string = process.cwd(),
  diagramsDirRel: string = DEFAULT_DIAGRAMS_DIR,
): VisualCheckReport {
  const diagramsAbs = join(root, diagramsDirRel);
  if (!existsSync(diagramsAbs)) {
    return { ok: true, checked: 0, findings: [] };
  }

  const specFiles = readdirSync(diagramsAbs)
    .filter((f) => f.endsWith('.gv-diagram.json'))
    .sort();
  if (specFiles.length === 0) {
    return { ok: true, checked: 0, findings: [] };
  }

  const findings: VisualCheckFinding[] = [];
  const manifestAbs = join(diagramsAbs, 'visual-manifest.json');
  if (!existsSync(manifestAbs)) {
    return {
      ok: false,
      checked: specFiles.length,
      findings: [
        {
          id: 'visual-manifest',
          file: `${toPosix(diagramsDirRel)}/visual-manifest.json`,
          message:
            'Falta visual-manifest.json. Ejecutá `npm run docs:visual` para compilar las láminas.',
        },
      ],
    };
  }

  const manifest = readJsonOrThrow<VisualManifest>(manifestAbs);
  const bySource = new Map(manifest.entries.map((e) => [e.source, e]));

  for (const file of specFiles) {
    const sourceAbs = join(diagramsAbs, file);
    const sourceRel = toPosix(relative(root, sourceAbs));
    const raw = readFileSync(sourceAbs, 'utf-8');
    const currentHash = sha256Text(raw);
    const entry = bySource.get(sourceRel);

    if (!entry) {
      findings.push({
        id: file,
        file: sourceRel,
        message: `El diagrama ${sourceRel} no figura en visual-manifest.json. Ejecutá \`npm run docs:visual\`.`,
      });
      continue;
    }

    if (entry.sourceSha256 !== currentHash) {
      findings.push({
        id: entry.id,
        file: sourceRel,
        message: `La fuente ${sourceRel} cambió desde el último render. Ejecutá \`npm run docs:visual\`.`,
      });
    }

    const outAbs = join(root, entry.output);
    if (!existsSync(outAbs)) {
      findings.push({
        id: entry.id,
        file: entry.output,
        message: `Falta la lámina compilada ${entry.output}. Ejecutá \`npm run docs:visual\`.`,
      });
    }
  }

  return {
    ok: findings.length === 0,
    checked: specFiles.length,
    findings,
  };
}

export async function renderRepoVisualsBatch(
  root: string = process.cwd(),
  configRel: string = DEFAULT_REPO_VISUALS_CONFIG,
  manifestRel: string = DEFAULT_REPO_VISUALS_MANIFEST,
): Promise<RepoVisualsManifest> {
  const configAbs = join(root, configRel);
  if (!existsSync(configAbs)) {
    throw new Error(`No existe la configuración de visuales de repos: ${configRel}`);
  }

  const config = readJsonOrThrow<RepoVisualsConfig>(configAbs);
  const brand = loadBrandAssets(root);
  const templateHash = computeRepoTemplateHash(root);
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ headless: true });

  const coverEntries: RepoCoverManifestEntry[] = [];
  const screenshotEntries: RepoScreenshotManifestEntry[] = [];

  try {
    for (const cover of config.covers) {
      const outAbs = join(root, cover.output);
      mkdirSync(dirname(outAbs), { recursive: true });
      const html = buildRepoCoverHtml(cover, brand, {
        width: config.coverWidth,
        height: config.coverHeight,
      });
      const page = await browser.newPage({
        viewport: { width: config.coverWidth, height: config.coverHeight },
        deviceScaleFactor: 2,
      });
      try {
        await page.setContent(html, { waitUntil: 'load' });
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await page.locator('#gv-capture').screenshot({ path: outAbs, type: 'png' });
      } finally {
        await page.close();
      }

      const dims = readPngDimensions(outAbs);
      if (!dims) throw new Error(`PNG inválido generado para portada ${cover.id}: ${cover.output}`);
      coverEntries.push({
        id: cover.id,
        repo: cover.repo,
        output: toPosix(cover.output),
        specSha256: sha256Text(JSON.stringify(cover)),
        outputSha256: sha256File(outAbs),
        width: dims.width,
        height: dims.height,
      });
    }

    for (const shot of config.screenshots) {
      const srcAbs = join(root, shot.source);
      if (!existsSync(srcAbs)) {
        throw new Error(`Falta captura origen para ${shot.id}: ${shot.source}`);
      }
      const outAbs = join(root, shot.output);
      mkdirSync(dirname(outAbs), { recursive: true });
      const width = shot.width ?? 1360;
      const mime = srcAbs.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
      const html = buildScreenshotFrameHtml(
        fileToDataUri(srcAbs, mime),
        { title: shot.title, url: shot.url, badge: shot.badge, width },
        brand,
      );
      const page = await browser.newPage({
        viewport: { width, height: 900 },
        deviceScaleFactor: 2,
      });
      try {
        await page.setContent(html, { waitUntil: 'load' });
        await page.evaluate(async () => {
          await document.fonts.ready;
        });
        await page.locator('#gv-capture').screenshot({ path: outAbs, type: 'png' });
      } finally {
        await page.close();
      }

      const dims = readPngDimensions(outAbs);
      if (!dims) throw new Error(`PNG inválido generado para captura ${shot.id}: ${shot.output}`);
      screenshotEntries.push({
        id: shot.id,
        repo: shot.repo,
        source: toPosix(shot.source),
        output: toPosix(shot.output),
        sourceSha256: sha256File(srcAbs),
        specSha256: sha256Text(JSON.stringify(shot)),
        outputSha256: sha256File(outAbs),
        width: dims.width,
        height: dims.height,
      });
    }
  } finally {
    await browser.close();
  }

  const manifest: RepoVisualsManifest = {
    canon: 'v2.0-APPLICATION-FINAL',
    tokensVersion: brand.tokens.version,
    templateHash,
    expectedCoverPixels: {
      width: config.coverWidth * 2,
      height: config.coverHeight * 2,
    },
    covers: coverEntries,
    screenshots: screenshotEntries,
  };
  const manifestAbs = join(root, manifestRel);
  mkdirSync(dirname(manifestAbs), { recursive: true });
  writeFileSync(manifestAbs, JSON.stringify(manifest, null, 2) + '\n');
  return manifest;
}

export function checkRepoVisualsFreshness(
  root: string = process.cwd(),
  configRel: string = DEFAULT_REPO_VISUALS_CONFIG,
  manifestRel: string = DEFAULT_REPO_VISUALS_MANIFEST,
): VisualCheckReport {
  const configAbs = join(root, configRel);
  if (!existsSync(configAbs)) {
    return { ok: true, checked: 0, findings: [] };
  }

  const config = readJsonOrThrow<RepoVisualsConfig>(configAbs);
  const totalItems = config.covers.length + config.screenshots.length;
  const manifestAbs = join(root, manifestRel);
  if (!existsSync(manifestAbs)) {
    return {
      ok: false,
      checked: Math.max(totalItems, 1),
      findings: [
        {
          id: 'repo-visuals-manifest',
          file: toPosix(manifestRel),
          message:
            'Falta repo-visuals-manifest.json. Ejecutá `npm run docs:visual -- repos` para compilar carátulas y capturas.',
        },
      ],
    };
  }

  const findings: VisualCheckFinding[] = [];
  const manifest = readJsonOrThrow<RepoVisualsManifest>(manifestAbs);
  const expectedTemplateHash = computeRepoTemplateHash(root);
  if (manifest.templateHash !== expectedTemplateHash) {
    findings.push({
      id: 'repo-template-hash',
      file: toPosix(manifestRel),
      message:
        'El canon de tokens/logo o la plantilla de carátulas cambió desde el último render. Ejecutá `npm run docs:visual -- repos`.',
    });
  }

  const expectedCoverW = config.coverWidth * 2;
  const expectedCoverH = config.coverHeight * 2;
  const coversById = new Map(manifest.covers.map((e) => [e.id, e]));

  for (const cover of config.covers) {
    const entry = coversById.get(cover.id);
    const outAbs = join(root, cover.output);
    if (!entry) {
      findings.push({
        id: cover.id,
        file: toPosix(cover.output),
        message: `La carátula ${cover.id} no figura en ${manifestRel}. Ejecutá \`npm run docs:visual -- repos\`.`,
      });
      continue;
    }
    if (entry.specSha256 !== sha256Text(JSON.stringify(cover))) {
      findings.push({
        id: cover.id,
        file: toPosix(configRel),
        message: `La especificación de carátula ${cover.id} cambió. Ejecutá \`npm run docs:visual -- repos\`.`,
      });
    }
    if (!existsSync(outAbs)) {
      findings.push({
        id: cover.id,
        file: toPosix(cover.output),
        message: `Falta la carátula compilada ${cover.output}.`,
      });
      continue;
    }
    const dims = readPngDimensions(outAbs);
    if (!dims || dims.width !== expectedCoverW || dims.height !== expectedCoverH) {
      findings.push({
        id: cover.id,
        file: toPosix(cover.output),
        message: `Dimensiones fuera de canon en ${cover.output}: esperado ${expectedCoverW}x${expectedCoverH}, actual ${dims ? `${dims.width}x${dims.height}` : 'no-PNG'}.`,
      });
    }
    if (sha256File(outAbs) !== entry.outputSha256) {
      findings.push({
        id: cover.id,
        file: toPosix(cover.output),
        message: `La carátula ${cover.output} fue alterada fuera del compositor oficial. Regenerá con \`npm run docs:visual -- repos\`.`,
      });
    }
  }

  const shotsById = new Map(manifest.screenshots.map((e) => [e.id, e]));
  for (const shot of config.screenshots) {
    const entry = shotsById.get(shot.id);
    const srcAbs = join(root, shot.source);
    const outAbs = join(root, shot.output);
    if (!existsSync(srcAbs)) {
      findings.push({
        id: shot.id,
        file: toPosix(shot.source),
        message: `Falta la captura fuente ${shot.source}.`,
      });
      continue;
    }
    if (!entry) {
      findings.push({
        id: shot.id,
        file: toPosix(shot.output),
        message: `La captura ${shot.id} no figura en ${manifestRel}. Ejecutá \`npm run docs:visual -- repos\`.`,
      });
      continue;
    }
    if (entry.specSha256 !== sha256Text(JSON.stringify(shot))) {
      findings.push({
        id: shot.id,
        file: toPosix(configRel),
        message: `La especificación de captura ${shot.id} cambió. Ejecutá \`npm run docs:visual -- repos\`.`,
      });
    }
    if (entry.sourceSha256 !== sha256File(srcAbs)) {
      findings.push({
        id: shot.id,
        file: toPosix(shot.source),
        message: `La captura fuente ${shot.source} cambió sin re-enmarcar ${shot.output}.`,
      });
    }
    if (!existsSync(outAbs)) {
      findings.push({
        id: shot.id,
        file: toPosix(shot.output),
        message: `Falta la captura enmarcada ${shot.output}.`,
      });
      continue;
    }
    if (sha256File(outAbs) !== entry.outputSha256) {
      findings.push({
        id: shot.id,
        file: toPosix(shot.output),
        message: `La captura enmarcada ${shot.output} fue modificada fuera del compositor oficial.`,
      });
    }
  }

  return {
    ok: findings.length === 0,
    checked: totalItems,
    findings,
  };
}

function readFlag(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx < 0 || idx + 1 >= argv.length) return undefined;
  return argv[idx + 1];
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);
  const root = process.cwd();
  const cmd = argv[0];

  if (argv.includes('--check')) {
    const diagramReport = checkVisualFreshness(root);
    const repoReport = checkRepoVisualsFreshness(root);
    const findings = [...diagramReport.findings, ...repoReport.findings];
    const total = diagramReport.checked + repoReport.checked;
    if (findings.length === 0) {
      console.log(
        `[docs:visual] OK — ${diagramReport.checked} lámina(s) + ${repoReport.checked} activo(s) de repos homologados (${total} totales).`,
      );
      process.exit(0);
    }
    console.error(`[docs:visual] FAIL — ${findings.length} hallazgo(s):`);
    for (const f of findings) console.error(`  - ${f.file}: ${f.message}`);
    process.exit(1);
  }

  if (cmd === 'diagrams') {
    const manifest = await renderDiagramBatch(root);
    console.log(
      `[docs:visual] OK — ${manifest.entries.length} lámina(s) compiladas bajo canon ${manifest.canon} (tokens v${manifest.tokensVersion}).`,
    );
    for (const e of manifest.entries) {
      console.log(`  - [${e.kind}] ${e.output} (${e.sourceSha256.slice(0, 12)}…)`);
    }
    return;
  }

  if (cmd === 'repos') {
    const repoManifest = await renderRepoVisualsBatch(root);
    console.log(
      `[docs:visual] OK — ${repoManifest.covers.length} carátula(s) (${repoManifest.expectedCoverPixels.width}x${repoManifest.expectedCoverPixels.height}) + ${repoManifest.screenshots.length} captura(s) enmarcadas bajo canon ${repoManifest.canon} (tokens v${repoManifest.tokensVersion}).`,
    );
    for (const c of repoManifest.covers) {
      console.log(`  - [cover] ${c.repo} -> ${c.output} (${c.width}x${c.height})`);
    }
    for (const s of repoManifest.screenshots) {
      console.log(`  - [shot]  ${s.repo} -> ${s.output} (${s.width}x${s.height})`);
    }
    return;
  }

  if (cmd === 'diagram') {
    const specPath = resolve(root, argv[1] ?? '');
    const outPath = resolve(root, argv[2] ?? '');
    const brand = loadBrandAssets(root);
    const spec = readJsonOrThrow<GvDiagramSpec>(specPath);
    const html = buildDiagramHtml(spec, toPosix(relative(root, specPath)), brand);
    await renderHtmlToPng(html, outPath, spec.width ?? 1360);
    console.log(`[docs:visual] diagram rendered -> ${toPosix(relative(root, outPath))}`);
    return;
  }

  if (cmd === 'frame-cover') {
    const artPath = resolve(root, argv[1] ?? '');
    const outPath = resolve(root, argv[2] ?? '');
    const title = readFlag(argv, '--title') ?? 'GentleVanguard';
    const subtitle = readFlag(argv, '--subtitle');
    const badge = readFlag(argv, '--badge');
    const version = readFlag(argv, '--version');
    const brand = loadBrandAssets(root);
    const mime = artPath.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
    const html = buildCoverFrameHtml(
      fileToDataUri(artPath, mime),
      { title, subtitle, badge, version },
      brand,
    );
    await renderHtmlToPng(html, outPath, 1360);
    console.log(`[docs:visual] cover framed -> ${toPosix(relative(root, outPath))}`);
    return;
  }

  if (cmd === 'frame-screenshot') {
    const shotPath = resolve(root, argv[1] ?? '');
    const outPath = resolve(root, argv[2] ?? '');
    const title = readFlag(argv, '--title') ?? 'GentleVanguard';
    const url = readFlag(argv, '--url');
    const badge = readFlag(argv, '--badge');
    const brand = loadBrandAssets(root);
    const html = buildScreenshotFrameHtml(
      fileToDataUri(shotPath, 'image/png'),
      { title, url, badge },
      brand,
    );
    await renderHtmlToPng(html, outPath, 1360);
    console.log(`[docs:visual] screenshot framed -> ${toPosix(relative(root, outPath))}`);
    return;
  }

  const manifest = await renderDiagramBatch(root);
  console.log(
    `[docs:visual] OK — ${manifest.entries.length} lámina(s) compiladas bajo canon ${manifest.canon} (tokens v${manifest.tokensVersion}).`,
  );
  for (const e of manifest.entries) {
    console.log(`  - [${e.kind}] ${e.output} (${e.sourceSha256.slice(0, 12)}…)`);
  }

  if (existsSync(join(root, DEFAULT_REPO_VISUALS_CONFIG))) {
    const repoManifest = await renderRepoVisualsBatch(root);
    console.log(
      `[docs:visual] OK — ${repoManifest.covers.length} carátula(s) + ${repoManifest.screenshots.length} captura(s) de repos compiladas.`,
    );
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error('[docs:visual] ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
