/**
 * pdf-ascii.js — motor PDF mínimo para Zoho CRM Functions (Node.js), sin npm.
 * Minimal PDF engine for Zoho CRM Functions (Node.js), no npm.
 *
 * - Helvetica / Helvetica-Bold (fuentes estándar: no se incrustan) con métricas AFM.
 * - Coordenadas en px de una maqueta (default carta horizontal 1056×816 @96dpi) → pt (×0.75).
 * - Salida 100% ASCII (acentos como escapes octales): necesario porque FormData de ZRC
 *   serializa los Buffer como JSON. Sube el resultado como string:
 *     form.append('file', doc.build(), 'reporte.pdf', 'application/pdf')
 * - Imagen monocromo opcional (logo): color sólido + SMask de alfa (zlib → base64).
 *
 * Uso / Usage:
 *   const doc = new PdfDoc();            // o new PdfDoc({ pageW: 816, pageH: 1056 }) para carta vertical
 *   doc.addPage();
 *   doc.rect(40, 40, 976, 3, { fill: '#c8102e' });
 *   doc.text(40, 80, 'Título con acentos: León', { size: 22, bold: true });
 *   doc.text(1016, 80, '$1,234.56', { size: 12, align: 'right' });
 *   const pdf = doc.build();             // string ASCII
 */
const zlib = require('zlib');

const PT = 0.75;

const W_REG = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015,
  667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  278, 278, 278, 469, 556, 333,
  556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500,
  334, 260, 334, 584];
const W_BOLD = [278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611, 975,
  722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611,
  333, 278, 333, 584, 556, 333,
  556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500,
  389, 280, 389, 584];
const W_SPECIAL = { '—': 1000, '–': 556, '…': 1000, '·': 278, '€': 556, '“': 333, '”': 333, '‘': 222, '’': 222, '•': 350 };
const WIN_ANSI = { '€': 0x80, '…': 0x85, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97 };

function charWidth(ch, bold) {
  if (W_SPECIAL[ch]) return W_SPECIAL[ch];
  let code = ch.charCodeAt(0);
  if (code < 32 || code > 126) code = ch.normalize('NFD').charCodeAt(0);
  return code >= 32 && code <= 126 ? (bold ? W_BOLD : W_REG)[code - 32] : 556;
}

function textWidth(str, size, bold) {
  let w = 0;
  for (const ch of String(str)) w += charWidth(ch, bold);
  return w * size / 1000;
}

function fitText(str, maxW, size, bold) {
  str = String(str);
  if (!maxW || textWidth(str, size, bold) <= maxW) return str;
  const chars = Array.from(str);
  while (chars.length && textWidth(chars.join('') + '…', size, bold) > maxW) chars.pop();
  return chars.join('').trimEnd() + '…';
}

/** Baja el tamaño hasta minSize antes de recortar. / Shrinks font down to minSize before truncating. */
function fitSize(str, maxW, size, minSize, bold) {
  let s = size;
  while (s > minSize && textWidth(str, s, bold) > maxW) s -= 0.5;
  return s;
}

function pdfString(str) {
  let out = '';
  for (const ch of String(str).replace(/[\r\n\t]+/g, ' ')) {
    let code = WIN_ANSI[ch] !== undefined ? WIN_ANSI[ch] : ch.charCodeAt(0);
    if (code > 255) code = 63;
    if (code === 92 || code === 40 || code === 41) out += '\\' + String.fromCharCode(code);
    else if (code < 32 || code > 126) out += '\\' + code.toString(8).padStart(3, '0');
    else out += String.fromCharCode(code);
  }
  return '(' + out + ')';
}

function rgb(hex) {
  const h = hex.replace('#', '');
  return [0, 2, 4].map(function (i) { return (parseInt(h.substr(i, 2), 16) / 255).toFixed(3); }).join(' ');
}

function f(n) { return (Math.round(n * 100) / 100).toString(); }

class PdfDoc {
  /**
   * @param {object} [opts]
   * @param {number} [opts.pageW=1056] ancho en px / width in px
   * @param {number} [opts.pageH=816]  alto en px / height in px
   * @param {object} [opts.logo] { w, h, rgb:[r,g,b], alphaZ64 } — alfa 8 bits fila por fila, zlib + base64
   */
  constructor(opts) {
    opts = opts || {};
    this.pageW = opts.pageW || 1056;
    this.pageH = opts.pageH || 816;
    this.logoCfg = opts.logo || null;
    this.pages = []; this.ops = null; this.usaLogo = false;
  }
  addPage() { this.ops = []; this.pages.push(this.ops); }
  setPage(i) { this.ops = this.pages[i]; }

  rect(x, y, w, h, o) {
    o = o || {};
    const H = this.pageH;
    const X = x * PT, Y = (H - y - h) * PT, Wd = w * PT, Hd = h * PT;
    const R = Math.min((o.r || 0) * PT, Wd / 2, Hd / 2);
    let path;
    if (R > 0) {
      const k = 0.5523 * R;
      path = [
        f(X + R) + ' ' + f(Y) + ' m', f(X + Wd - R) + ' ' + f(Y) + ' l',
        f(X + Wd - R + k) + ' ' + f(Y) + ' ' + f(X + Wd) + ' ' + f(Y + R - k) + ' ' + f(X + Wd) + ' ' + f(Y + R) + ' c',
        f(X + Wd) + ' ' + f(Y + Hd - R) + ' l',
        f(X + Wd) + ' ' + f(Y + Hd - R + k) + ' ' + f(X + Wd - R + k) + ' ' + f(Y + Hd) + ' ' + f(X + Wd - R) + ' ' + f(Y + Hd) + ' c',
        f(X + R) + ' ' + f(Y + Hd) + ' l',
        f(X + R - k) + ' ' + f(Y + Hd) + ' ' + f(X) + ' ' + f(Y + Hd - R + k) + ' ' + f(X) + ' ' + f(Y + Hd - R) + ' c',
        f(X) + ' ' + f(Y + R) + ' l',
        f(X) + ' ' + f(Y + R - k) + ' ' + f(X + R - k) + ' ' + f(Y) + ' ' + f(X + R) + ' ' + f(Y) + ' c', 'h'
      ].join(' ');
    } else {
      path = f(X) + ' ' + f(Y) + ' ' + f(Wd) + ' ' + f(Hd) + ' re';
    }
    let paint = 'n';
    if (o.fill && o.stroke) paint = 'B'; else if (o.fill) paint = 'f'; else if (o.stroke) paint = 'S';
    this.ops.push('q ' + (o.fill ? rgb(o.fill) + ' rg ' : '') +
      (o.stroke ? rgb(o.stroke) + ' RG ' + f((o.lw || 1) * PT) + ' w ' : '') + path + ' ' + paint + ' Q');
  }

  hline(x1, x2, y, color, lw) { this.rect(x1, y, x2 - x1, lw || 1, { fill: color }); }

  /** Texto en la línea base `baseline` (px desde arriba). Regresa el ancho en px. */
  text(x, baseline, str, o) {
    o = o || {};
    const size = o.size || 12, bold = !!o.bold;
    let s = String(str == null ? '' : str);
    if (o.upper) s = s.toUpperCase();
    if (o.maxW) s = fitText(s, o.maxW, size, bold);
    const w = textWidth(s, size, bold);
    let tx = x;
    if (o.align === 'right') tx = x - w;
    else if (o.align === 'center') tx = x - w / 2;
    this.ops.push('BT /' + (bold ? 'F2' : 'F1') + ' ' + f(size * PT) + ' Tf ' + rgb(o.color || '#1f2328') + ' rg ' +
      f(tx * PT) + ' ' + f((this.pageH - baseline) * PT) + ' Td ' + pdfString(s) + ' Tj ET');
    return w;
  }

  /** Logo con esquina superior izquierda en (x, y) y ancho w (px). Requiere opts.logo. */
  logo(x, y, w) {
    const L = this.logoCfg;
    if (!L) throw new Error('PdfDoc: falta opts.logo');
    const h = w * L.h / L.w;
    this.usaLogo = true;
    this.ops.push('q ' + f(w * PT) + ' 0 0 ' + f(h * PT) + ' ' + f(x * PT) + ' ' + f((this.pageH - y - h) * PT) + ' cm /Logo Do Q');
    return h;
  }

  /** PDF como string ASCII (1 byte = 1 carácter). */
  build() {
    const objs = [];
    const n = this.pages.length;
    const imgObj = 5 + n * 2, maskObj = imgObj + 1;
    const xobj = this.usaLogo ? ' /XObject << /Logo ' + imgObj + ' 0 R >>' : '';
    const box = '[0 0 ' + this.pageW * PT + ' ' + this.pageH * PT + ']';
    objs.push('<< /Type /Catalog /Pages 2 0 R >>');
    objs.push('<< /Type /Pages /Kids [' + this.pages.map(function (_, i) { return (5 + i * 2) + ' 0 R'; }).join(' ') + '] /Count ' + n + ' >>');
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    objs.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');
    this.pages.forEach(function (ops, i) {
      const content = ops.join('\n');
      objs.push('<< /Type /Page /Parent 2 0 R /MediaBox ' + box + ' /Resources << /Font << /F1 3 0 R /F2 4 0 R >>' +
        xobj + ' >> /Contents ' + (6 + i * 2) + ' 0 R >>');
      objs.push('<< /Length ' + content.length + ' >>\nstream\n' + content + '\nendstream');
    });
    if (this.usaLogo) {
      const L = this.logoCfg;
      const solid = Buffer.alloc(L.w * L.h * 3);
      for (let p = 0; p < solid.length; p += 3) { solid[p] = L.rgb[0]; solid[p + 1] = L.rgb[1]; solid[p + 2] = L.rgb[2]; }
      const imgHex = zlib.deflateSync(solid).toString('hex') + '>';
      const maskHex = Buffer.from(L.alphaZ64, 'base64').toString('hex') + '>';
      const dict = ' /Width ' + L.w + ' /Height ' + L.h + ' /BitsPerComponent 8 /Filter [/ASCIIHexDecode /FlateDecode]';
      objs.push('<< /Type /XObject /Subtype /Image' + dict + ' /ColorSpace /DeviceRGB /SMask ' + maskObj + ' 0 R /Length ' + imgHex.length + ' >>\nstream\n' + imgHex + '\nendstream');
      objs.push('<< /Type /XObject /Subtype /Image' + dict + ' /ColorSpace /DeviceGray /Length ' + maskHex.length + ' >>\nstream\n' + maskHex + '\nendstream');
    }
    let out = '%PDF-1.4\n';
    const offsets = [];
    objs.forEach(function (o, i) { offsets.push(out.length); out += (i + 1) + ' 0 obj\n' + o + '\nendobj\n'; });
    const xref = out.length;
    out += 'xref\n0 ' + (objs.length + 1) + '\n0000000000 65535 f \n';
    offsets.forEach(function (off) { out += String(off).padStart(10, '0') + ' 00000 n \n'; });
    out += 'trailer\n<< /Size ' + (objs.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n';
    if (/[^\x00-\x7f]/.test(out)) throw new Error('PDF con caracteres no ASCII');
    return out;
  }
}

/*
 * Para preparar opts.logo desde un PNG monocromo (PowerShell, Windows):
 *   - Leer el PNG con System.Drawing, extraer el canal alfa (W*H bytes, fila por fila),
 *   - comprimir en formato zlib (78 9C + deflate + adler32), convertir a base64.
 * El color sólido (rgb) es el color dominante del logo.
 */

// En una Function creada desde la UI no hay require de archivos locales: copia este motor dentro
// del .js de la función y BORRA la línea siguiente (pisaría el module.exports del handler).
// A Function created from the UI can't require local files: paste this engine into the function's
// .js and DELETE the next line (it would overwrite the handler's module.exports).
module.exports = { PdfDoc, textWidth, fitText, fitSize, PT };
