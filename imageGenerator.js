import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import { Resvg } from '@resvg/resvg-js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const TEMPLATE_PATH = path.join(__dirname, 'template.jpg');
const FONT_PATH = path.join(__dirname, 'font.ttf');

let templateBufferCache = null;
let cleanPatchesCache = null;

function getTemplateBuffer() {
  if (!templateBufferCache) {
    templateBufferCache = fs.readFileSync(TEMPLATE_PATH);
  }
  return templateBufferCache;
}

/**
 * Create seamless background patches sampled directly from clean rows of template.jpg
 * so there is no visible seam or color mismatch on the glass panel.
 */
async function getCleanPatches() {
  if (cleanPatchesCache) return cleanPatchesCache;
  const tpl = getTemplateBuffer();

  // Soft-edged alpha mask generator via SVG
  const makeFeatheredPatch = async (srcLeft, srcTop, width, patchHeight, radius = 8) => {
    const strip = await sharp(tpl)
      .extract({ left: srcLeft, top: srcTop, width, height: 6 })
      .resize(width, patchHeight, { fit: 'fill' })
      .blur(2.5)
      .png()
      .toBuffer();

    const maskSvg = Buffer.from(
      `<svg width="${width}" height="${patchHeight}" xmlns="http://www.w3.org/2000/svg">
        <defs>
          <filter id="b"><feGaussianBlur stdDeviation="3"/></filter>
        </defs>
        <rect x="3" y="4" width="${width - 6}" height="${patchHeight - 8}" rx="${radius}" fill="white" filter="url(#b)"/>
      </svg>`
    );

    const mask = await sharp(maskSvg).extractChannel(0).toBuffer();
    return sharp(strip)
      .ensureAlpha()
      .composite([{ input: mask, blend: 'dest-in' }])
      .png()
      .toBuffer();
  };

  // Amount area: sample clean row at y=357 (x=524..964 -> width 440), place at y=296..364 (height 68)
  const amtPatch = await makeFeatheredPatch(524, 357, 440, 68, 8);

  // Date value area: sample clean row at y=426 (x=724..928 -> width 204), place at y=388..428 (height 40)
  const datePatch = await makeFeatheredPatch(724, 426, 204, 40, 6);

  // Time value area: sample clean row at y=428 (x=724..928 -> width 204), place at y=432..474 (height 42)
  const timePatch = await makeFeatheredPatch(724, 428, 204, 42, 6);

  cleanPatchesCache = { amtPatch, datePatch, timePatch };
  return cleanPatchesCache;
}

/**
 * Format current date (MM/DD/YYYY) and 24h time (HH:MM:SS) in Asia/Dhaka (UTC+6)
 */
export function getFormattedDateTime(timestampSec = null) {
  const date = timestampSec ? new Date(timestampSec * 1000) : new Date();

  const dateParts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Dhaka',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);

  const month = dateParts.find(p => p.type === 'month')?.value || '12';
  const day = dateParts.find(p => p.type === 'day')?.value || '03';
  const year = dateParts.find(p => p.type === 'year')?.value || '2026';

  const timeStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Dhaka',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(date);

  return {
    dateStr: `${month}/${day}/${year}`,
    timeStr
  };
}

/**
 * Escape XML special characters for SVG
 */
function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Generate a dynamic proof JPEG buffer with matching amount, date, and time
 * rendered cleanly onto template.jpg
 */
export async function generateProofImage({ amount, dateStr, timeStr }) {
  const amountDisplay = `${amount} USDT`;
  const safeAmount = escapeXml(amountDisplay);
  const safeDate = escapeXml(dateStr);
  const safeTime = escapeXml(timeStr);

  // Scale amount font size slightly if string is very long so it always fits the panel
  const amountFontSize = amountDisplay.length > 14 ? 46 : amountDisplay.length > 11 ? 52 : 56;

  const svg = `<svg width="1024" height="571" viewBox="0 0 1024 571" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="goldText" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#fffd8a"/>
      <stop offset="50%" stop-color="#ffdc2e"/>
      <stop offset="100%" stop-color="#f2a200"/>
    </linearGradient>
    <linearGradient id="cyanText" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#96fcff"/>
      <stop offset="50%" stop-color="#1ff4ff"/>
      <stop offset="100%" stop-color="#00d2fa"/>
    </linearGradient>
    <filter id="textShadow" x="-10%" y="-10%" width="120%" height="120%">
      <feDropShadow dx="0" dy="2" stdDeviation="2" flood-color="#000514" flood-opacity="0.9"/>
    </filter>
  </defs>

  <!-- New Amount -->
  <text x="740" y="348"
        text-anchor="middle"
        font-family="Impact"
        font-size="${amountFontSize}"
        letter-spacing="1.5"
        fill="url(#goldText)"
        filter="url(#textShadow)">${safeAmount}</text>

  <!-- New Date -->
  <text x="738" y="420"
        text-anchor="start"
        font-family="Impact"
        font-size="31"
        letter-spacing="1"
        fill="url(#cyanText)"
        filter="url(#textShadow)">${safeDate}</text>

  <!-- New Time -->
  <text x="738" y="464"
        text-anchor="start"
        font-family="Impact"
        font-size="31"
        letter-spacing="1"
        fill="url(#cyanText)"
        filter="url(#textShadow)">${safeTime}</text>
</svg>`;

  const resvg = new Resvg(svg, {
    fitTo: { mode: 'original' },
    font: {
      fontFiles: [FONT_PATH],
      loadSystemFonts: false,
      defaultFontFamily: 'Impact'
    }
  });

  const textOverlayPng = resvg.render().asPng();
  const patches = await getCleanPatches();

  const compositedBuffer = await sharp(getTemplateBuffer())
    .composite([
      { input: patches.amtPatch, left: 524, top: 296 },
      { input: patches.datePatch, left: 724, top: 388 },
      { input: patches.timePatch, left: 724, top: 432 },
      { input: textOverlayPng, left: 0, top: 0 }
    ])
    .png()
    .toBuffer();

  return sharp(compositedBuffer)
    .resize(800, 446)
    .jpeg({ quality: 76, mozjpeg: true })
    .toBuffer();
}
