/**
 * Build the official GentleVanguard PowerPoint TEMPLATE.
 *
 * The generator produces decks from code; this produces a .pptx with real slide
 * MASTERS, so a designer can open it in PowerPoint, pick a master and build
 * slides by hand with the brand already applied.
 *
 * Usage: node build/template.js
 */

import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pptxgen from 'pptxgenjs';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';

import { GEO, FONTS, TYPE, CANON, CANON_LIGHT } from '../theme/tokens.js';
import { BRAND_ICON, BRAND_ICON_TRANSPARENT, BRAND_WORDMARK_TRANSPARENT, ASSET_GEN } from '../theme/kit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DECKS_DIR = path.resolve(__dirname, '..');
const OUT = path.join(DECKS_DIR, 'output');

const COVER_BG = path.join(ASSET_GEN, 'cover-bg.png');
const COVER_BG_LIGHT = path.join(ASSET_GEN, 'cover-bg-light.png');
const CONTENT_BG = path.join(ASSET_GEN, 'content-bg.png');
const LIGHT_BG = path.join(ASSET_GEN, 'light-bg.png');
/** Official cover artwork: AI hero with the navy scrim baked in. */
const COVER_HERO = path.join(ASSET_GEN, 'cover-hero-negocio.png');

/** Height of the content placeholder band, in inches. */
const CONTENT_BOTTOM_LOCAL = GEO.contentBottom - GEO.bodyY;

/** Full-bleed brand bar at the very top edge. */
const topBar = (accentA, accentB) => [
  { rect: { x: 0, y: 0, w: GEO.W * 0.42, h: GEO.topEdge, fill: { color: accentA } } },
  { rect: { x: GEO.W * 0.42, y: 0, w: GEO.W * 0.58, h: GEO.topEdge, fill: { color: accentB } } },
];

const pres = new pptxgen();
pres.layout = 'LAYOUT_16x9';
pres.author = 'GentleVanguard';
pres.company = 'GentleVanguard';
pres.title = 'GentleVanguard - Template oficial de presentaciones';
pres.subject = 'Template oficial del stack para presentaciones corporativas';

/* ------------------------------------------------------------------ *
 * Master 1: cover (dark canon)
 * ------------------------------------------------------------------ */
pres.defineSlideMaster({
  title: 'GV_PORTADA',
  background: { path: COVER_BG },
  objects: [
    ...topBar(CANON.purple, CANON.cyan),
    { image: { path: BRAND_WORDMARK_TRANSPARENT, x: GEO.M, y: 0.52, w: 2.05, h: 0.42 } },
    {
      placeholder: {
        options: {
          name: 'kicker',
          type: 'body',
          x: GEO.M,
          y: 1.42,
          w: 7.6,
          h: 0.24,
          fontFace: FONTS.body,
          fontSize: TYPE.eyebrow,
          bold: true,
          color: CANON.cyan,
          charSpacing: 2.2,
          align: 'left',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'titulo',
          type: 'title',
          x: GEO.M,
          y: 1.72,
          w: 8.5,
          h: 1.25,
          fontFace: FONTS.display,
          fontSize: 38,
          bold: true,
          color: CANON.text,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'bajada',
          type: 'body',
          x: GEO.M,
          y: 3.08,
          w: 7.4,
          h: 0.62,
          fontFace: FONTS.body,
          fontSize: 13.5,
          color: CANON.muted,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'pie',
          type: 'body',
          x: GEO.M,
          y: 4.58,
          w: 6.5,
          h: 0.24,
          fontFace: FONTS.body,
          fontSize: 8.6,
          color: CANON.faint,
          align: 'left',
        },
      },
    },
  ],
});

/* ------------------------------------------------------------------ *
 * Master 2: content (light corporate surface)
 * ------------------------------------------------------------------ */
pres.defineSlideMaster({
  title: 'GV_CONTENIDO',
  background: { path: LIGHT_BG },
  objects: [
    ...topBar(CANON.purpleSoft, CANON_LIGHT.accentText),
    { image: { path: BRAND_ICON_TRANSPARENT, x: GEO.W - GEO.M - 0.34, y: GEO.eyebrowY - 0.03, w: 0.34, h: 0.34 } },
    {
      placeholder: {
        options: {
          name: 'kicker',
          type: 'body',
          x: GEO.M,
          y: GEO.eyebrowY,
          w: 7.2,
          h: 0.2,
          fontFace: FONTS.body,
          fontSize: TYPE.eyebrow,
          bold: true,
          color: CANON_LIGHT.accentText,
          charSpacing: 1.8,
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'titulo',
          type: 'title',
          x: GEO.M,
          y: GEO.titleY,
          w: 8.0,
          h: 0.52,
          fontFace: FONTS.display,
          fontSize: TYPE.h1,
          bold: true,
          color: CANON_LIGHT.text,
          align: 'left',
          valign: 'middle',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'contenido',
          type: 'body',
          x: GEO.M,
          y: 1.36,
          w: GEO.CW,
          h: CONTENT_BOTTOM_LOCAL,
          fontFace: FONTS.body,
          fontSize: TYPE.body,
          color: CANON_LIGHT.muted,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'firma',
          type: 'body',
          x: GEO.M,
          y: GEO.footerY,
          w: 5.0,
          h: 0.22,
          fontFace: FONTS.display,
          fontSize: 8.5,
          bold: true,
          color: CANON_LIGHT.text,
          align: 'left',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'pagina',
          type: 'body',
          x: GEO.pageNumX,
          y: GEO.pageNumY,
          w: 0.5,
          h: 0.26,
          fontFace: FONTS.mono,
          fontSize: 9,
          color: CANON_LIGHT.accentAltText,
          align: 'right',
        },
      },
    },
  ],
});

/* ------------------------------------------------------------------ *
 * Master 3: content (dark canon surface)
 * ------------------------------------------------------------------ */
pres.defineSlideMaster({
  title: 'GV_CONTENIDO_OSCURO',
  background: { path: CONTENT_BG },
  objects: [
    ...topBar(CANON.purple, CANON.cyan),
    { image: { path: BRAND_ICON_TRANSPARENT, x: GEO.W - GEO.M - 0.34, y: GEO.eyebrowY - 0.03, w: 0.34, h: 0.34 } },
    {
      placeholder: {
        options: {
          name: 'kicker',
          type: 'body',
          x: GEO.M,
          y: GEO.eyebrowY,
          w: 7.2,
          h: 0.2,
          fontFace: FONTS.body,
          fontSize: TYPE.eyebrow,
          bold: true,
          color: CANON.cyan,
          charSpacing: 1.8,
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'titulo',
          type: 'title',
          x: GEO.M,
          y: GEO.titleY,
          w: 8.0,
          h: 0.52,
          fontFace: FONTS.display,
          fontSize: TYPE.h1,
          bold: true,
          color: CANON.text,
          align: 'left',
          valign: 'middle',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'contenido',
          type: 'body',
          x: GEO.M,
          y: 1.36,
          w: GEO.CW,
          h: CONTENT_BOTTOM_LOCAL,
          fontFace: FONTS.body,
          fontSize: TYPE.body,
          color: CANON.muted,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'firma',
          type: 'body',
          x: GEO.M,
          y: GEO.footerY,
          w: 5.0,
          h: 0.22,
          fontFace: FONTS.display,
          fontSize: 8.5,
          bold: true,
          color: CANON.text,
          align: 'left',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'pagina',
          type: 'body',
          x: GEO.pageNumX,
          y: GEO.pageNumY,
          w: 0.5,
          h: 0.26,
          fontFace: FONTS.mono,
          fontSize: 9,
          color: CANON.purpleSoft,
          align: 'right',
        },
      },
    },
  ],
});

/* ------------------------------------------------------------------ *
 * Master 4: section divider (dark)
 * ------------------------------------------------------------------ */
pres.defineSlideMaster({
  title: 'GV_SEPARADOR',
  background: { path: COVER_BG },
  objects: [
    ...topBar(CANON.purple, CANON.cyan),
    { rect: { x: 0, y: 0, w: 0.14, h: GEO.H, fill: { color: CANON.cyan } } },
    {
      placeholder: {
        options: {
          name: 'numero',
          type: 'body',
          x: GEO.M,
          y: 1.62,
          w: 1.5,
          h: 0.9,
          fontFace: FONTS.display,
          fontSize: 54,
          bold: true,
          color: CANON.cyan,
          align: 'left',
          valign: 'middle',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'titulo',
          type: 'title',
          x: GEO.M,
          y: 2.56,
          w: 8.3,
          h: 0.8,
          fontFace: FONTS.display,
          fontSize: 30,
          bold: true,
          color: CANON.text,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'bajada',
          type: 'body',
          x: GEO.M,
          y: 3.42,
          w: 7.3,
          h: 0.72,
          fontFace: FONTS.body,
          fontSize: 12.5,
          color: CANON.muted,
          align: 'left',
          valign: 'top',
        },
      },
    },
  ],
});

/* ------------------------------------------------------------------ *
 * Master 5: closing (dark)
 * ------------------------------------------------------------------ */
pres.defineSlideMaster({
  title: 'GV_CIERRE',
  background: { path: COVER_BG },
  objects: [
    ...topBar(CANON.purple, CANON.cyan),
    { image: { path: BRAND_WORDMARK_TRANSPARENT, x: GEO.M, y: 0.55, w: 2.05, h: 0.42 } },
    {
      placeholder: {
        options: {
          name: 'titulo',
          type: 'title',
          x: GEO.M,
          y: 1.4,
          w: 7.6,
          h: 0.9,
          fontFace: FONTS.display,
          fontSize: 34,
          bold: true,
          color: CANON.text,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'bajada',
          type: 'body',
          x: GEO.M,
          y: 2.38,
          w: 6.6,
          h: 0.72,
          fontFace: FONTS.body,
          fontSize: 12.5,
          color: CANON.muted,
          align: 'left',
          valign: 'top',
        },
      },
    },
    {
      placeholder: {
        options: {
          name: 'contacto',
          type: 'body',
          x: GEO.M,
          y: 4.06,
          w: 6.2,
          h: 0.9,
          fontFace: FONTS.body,
          fontSize: 10,
          color: CANON.muted,
          align: 'left',
          valign: 'top',
        },
      },
    },
  ],
});

/* ------------------------------------------------------------------ *
 * Master 6: cover with the official artwork
 * ------------------------------------------------------------------ */
if (existsSync(COVER_HERO)) {
  pres.defineSlideMaster({
    title: 'GV_PORTADA_ART',
    background: { path: COVER_HERO },
    objects: [
      ...topBar(CANON.purple, CANON.cyan),
      { image: { path: BRAND_WORDMARK_TRANSPARENT, x: GEO.M, y: 0.52, w: 2.05, h: 0.42 } },
      {
        placeholder: {
          options: {
            name: 'kicker',
            type: 'body',
            x: GEO.M,
            y: 1.42,
            w: 5.9,
            h: 0.24,
            fontFace: FONTS.body,
            fontSize: TYPE.eyebrow,
            bold: true,
            color: CANON.cyan,
            charSpacing: 2.2,
            align: 'left',
          },
        },
      },
      {
        placeholder: {
          options: {
            name: 'titulo',
            type: 'title',
            x: GEO.M,
            y: 1.72,
            w: 6.15,
            h: 1.25,
            fontFace: FONTS.display,
            fontSize: 34,
            bold: true,
            color: CANON.text,
            align: 'left',
            valign: 'top',
          },
        },
      },
      {
        placeholder: {
          options: {
            name: 'bajada',
            type: 'body',
            x: GEO.M,
            y: 3.08,
            w: 5.5,
            h: 0.95,
            fontFace: FONTS.body,
            fontSize: 13.5,
            color: CANON.muted,
            align: 'left',
            valign: 'top',
          },
        },
      },
      {
        placeholder: {
          options: {
            name: 'pie',
            type: 'body',
            x: GEO.M,
            y: 4.34,
            w: 6.5,
            h: 0.24,
            fontFace: FONTS.body,
            fontSize: 8.6,
            color: CANON.faint,
            align: 'left',
          },
        },
      },
    ],
  });
}

/* ------------------------------------------------------------------ *
 * Sample slides that document each master
 * ------------------------------------------------------------------ */
const samples = [
  {
    masterName: 'GV_PORTADA',
    kicker: 'SOFTWARE A MEDIDA - AUTOMATIZACIÓN - IA APLICADA',
    titulo: 'Título de portada',
    bajada: 'Bajada de una línea: qué es esto y para quién es.',
    pie: 'Ciudad, país - año',
  },
  ...(existsSync(COVER_HERO)
    ? [
        {
          masterName: 'GV_PORTADA_ART',
          kicker: 'SOFTWARE A MEDIDA - AUTOMATIZACIÓN - IA APLICADA',
          titulo: 'Portada con arte oficial',
          bajada: 'La misma portada, con la ilustración oficial de GentleVanguard y su velo navy.',
          pie: 'Ciudad, país - año',
        },
      ]
    : []),
  {
    masterName: 'GV_CONTENIDO',
    kicker: 'SECCIÓN',
    titulo: 'Título de contenido',
    contenido:
      'Zona de contenido. Usá tarjetas, tablas o diagramas según el tipo de página.\n\nRegla: una idea por diapositiva.',
    firma: 'GentleVanguard',
    pagina: '1',
  },
  {
    masterName: 'GV_CONTENIDO_OSCURO',
    kicker: 'SECCIÓN',
    titulo: 'Título de contenido (superficie oscura)',
    contenido:
      'Zona de contenido sobre el canon midnight navy. Útil para slides de impacto o demos en pantalla.',
    firma: 'GentleVanguard',
    pagina: '2',
  },
  {
    masterName: 'GV_SEPARADOR',
    numero: '01',
    titulo: 'Nombre de la sección',
    bajada: 'Una línea que explica qué viene en esta sección.',
  },
  {
    masterName: 'GV_CIERRE',
    titulo: 'Cierre y llamada a la acción',
    bajada: 'Lo que querés que la persona haga después de ver esta presentación.',
    contacto: 'WhatsApp: +54 9 264 545-2221\nCorreo: gentlevanguard@gmail.com',
  },
];

for (const s of samples) {
  const slide = pres.addSlide({ masterName: s.masterName });
  for (const [key, value] of Object.entries(s)) {
    if (key === 'masterName') continue;
    slide.addText(value, { placeholder: key });
  }
}

const out = path.join(OUT, 'gv-template-oficial.pptx');
await pres.writeFile({ fileName: out });

/**
 * Element-map sidecar for the template. The colour gate reads the surface of
 * every slide from here: the masters alternate between the dark canon surface
 * and the light corporate surface.
 */
const MASTER_SURFACE = {
  GV_PORTADA: { layout: 'cover', surface: 'dark' },
  GV_PORTADA_ART: { layout: 'cover', surface: 'dark' },
  GV_CONTENIDO: { layout: 'content', surface: 'light' },
  GV_CONTENIDO_OSCURO: { layout: 'content', surface: 'dark' },
  GV_SEPARADOR: { layout: 'section', surface: 'dark' },
  GV_CIERRE: { layout: 'closing', surface: 'dark' },
};
const sidecar = {
  $schema: 'mavis.ppt_element_map.v1',
  deck: 'gv-template-oficial',
  title: pres.title,
  theme: 'hybrid',
  source: 'docs/presentations/decks/build/template.js',
  slides: samples.map((s, i) => {
    const meta = MASTER_SURFACE[s.masterName] ?? { layout: s.masterName, surface: 'light' };
    return {
      index: i + 1,
      layout: meta.layout,
      master: s.masterName,
      surface: meta.surface,
      elements: Object.entries(s)
        .filter(([k]) => k !== 'masterName')
        .map(([k, v]) => ({
          elementId: `${meta.layout}-${k}`,
          role: k,
          type: typeof v === 'string' ? 'string' : 'unknown',
          text: typeof v === 'string' ? v : undefined,
          editable: true,
        })),
    };
  }),
};
await writeFile(
  out.replace(/\.pptx$/, '.mavis-ppt-map.json'),
  JSON.stringify(sidecar, null, 2),
  'utf8'
);

console.log(`template -> ${out}`);

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(`masters: GV_PORTADA, GV_PORTADA_ART, GV_CONTENIDO, GV_CONTENIDO_OSCURO, GV_SEPARADOR, GV_CIERRE`);
}
