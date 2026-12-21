#!/usr/bin/env node

/**
 * doc-visual-studio.ts — Compositor y renderizador visual nativo de GentleVanguard.
 *
 * Implementa el Pipeline Visual Documental en 3 Capas (`NORM-VISUAL-DOCS-001`):
 *   - Capa 1 (`frame-cover`): enmarca arte base (ej. generado con Gemini/Nano Banana)
 *     con el canon GV (paleta `TOKENS-v2.json`, fuentes self-host Poppins/Inter/JetBrains Mono,
 *     monograma oficial `gv-transparent.svg`, wordmark gradiente 3-stop, badge de versión).
 *   - Capa 2 (`diagram` / `batch`): compila especificaciones declarativas `.gv-diagram.json`
 *     (architecture, components, sequence, pipeline) a láminas PNG 2x homologadas GV,
 *     registrando `sourceSha256` en `visual-manifest.json` para verificación de vigencia.
 *   - Capa 3 (`frame-screenshot`): enmarca capturas de producto/UI con chrome uniforme GV.
 *
 * Uso:
 *   node --import tsx src/tools/doc-visual-studio.ts                          # renderiza docs/assets/diagrams/*.gv-diagram.json
 *   node --import tsx src/tools/doc-visual-studio.ts --check                  # verifica que los PNG coincidan con sus fuentes JSON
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
  const logoAbs = existsSync(transparentSvg) ? transparentSvg : fallbackLogo;
  const logoSvgDataUri = existsSync(logoAbs) ? fileToDataUri(logoAbs, 'image/svg+xml') : '';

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
      width: 28px;
      height: 28px;
      object-fit: contain;
    }
    .gv-wordmark {
      font-family: 'Poppins', sans-serif;
      font-weight: 700;
      font-size: 16px;
      letter-spacing: -0.015em;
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
          ${brand.logoSvgDataUri ? `<img class="gv-logo" style="width:22px;height:22px;" src="${brand.logoSvgDataUri}" alt="GV" />` : ''}
        </div>
      </div>
      <img class="gv-shot-img" src="${shotDataUri}" alt="${escapeHtml(options.title)}" />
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
    const report = checkVisualFreshness(root);
    if (report.ok) {
      console.log(`[docs:visual] OK — ${report.checked} lámina(s) declarativas vigentes.`);
      process.exit(0);
    }
    console.error(`[docs:visual] FAIL — ${report.findings.length} hallazgo(s):`);
    for (const f of report.findings) console.error(`  - ${f.file}: ${f.message}`);
    process.exit(1);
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
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((err) => {
    console.error('[docs:visual] ERROR:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
