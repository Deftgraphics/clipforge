'use strict';
/* ASS subtitle builder with layered drop shadows. */

function assColor(hex, alpha = 0) {
  const h = String(hex || '#ffffff').replace('#', '').padEnd(6, 'f');
  const r = h.slice(0, 2);
  const g = h.slice(2, 4);
  const b = h.slice(4, 6);
  const a = Math.max(0, Math.min(255, Math.round(alpha))).toString(16).padStart(2, '0').toUpperCase();
  return `&H${a}${b}${g}${r}&`;
}

function assTime(sec) {
  const s = Math.max(0, sec);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rest = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${rest.toFixed(2).padStart(5, '0')}`;
}

function esc(s) {
  return String(s).replace(/[{}]/g, '').replace(/\r?\n/g, ' ').trim();
}

function stripTags(s) {
  return String(s).replace(/\{[^}]*\}/g, '');
}

function buildChunks(cap) {
  const words = Array.isArray(cap.words) ? cap.words.filter((w) => w && String(w.word).trim()) : [];
  const per = Math.min(6, Math.max(2, Number(cap.wordsPerChunk) || 4));

  if (words.length) {
    const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
    const groups = [];
    let cur = [];
    const flush = () => {
      if (!cur.length) return;
      groups.push({
        words: cur,
        start: Math.max(0, num(cur[0].start)),
        end: Math.max(num(cur[0].start) + 0.2, num(cur[cur.length - 1].end)),
      });
      cur = [];
    };

    for (let i = 0; i < words.length; i += 1) {
      const w = words[i];
      if (!cur.length) {
        cur.push(w);
        continue;
      }
      const prev = cur[cur.length - 1];
      const gap = Math.max(0, num(w.start) - num(prev.end));
      const span = Math.max(0, num(w.end) - num(cur[0].start));
      const prevText = String(prev.word || '').trim();
      const nextText = String((words[i + 1] || {}).word || '').trim();
      const hardStop = /[.!?…]$/.test(prevText);
      const softStop = /[,;:]$/.test(prevText);
      const nextEnds = /[.!?…]$/.test(nextText);
      const tooLong = cur.length >= per + (nextEnds ? 2 : 0) || span >= 2.7;
      if (tooLong || gap >= 0.45 || (hardStop && cur.length >= 2) || (softStop && cur.length >= per - 1)) {
        flush();
      }
      cur.push(w);
    }
    flush();

    // A lone word between phrases reads badly; fold it into the previous chunk.
    for (let i = 1; i < groups.length; i += 1) {
      if (groups[i].words.length === 1 && groups[i - 1].words.length <= per + 1) {
        groups[i - 1].words.push(...groups[i].words);
        groups[i - 1].end = Math.max(groups[i - 1].end, groups[i].end);
        groups.splice(i, 1);
        i -= 1;
      }
    }

    for (let i = 0; i < groups.length; i += 1) {
      const c = groups[i];
      const lastEnd = num(c.words[c.words.length - 1].end);
      let end = Math.max(lastEnd + 0.06, lastEnd + 0.26);
      const next = groups[i + 1];
      if (next) end = Math.min(end, Math.max(lastEnd + 0.05, next.start - 0.02));
      c.end = end;
    }
    return groups;
  }

  const text = String(cap.text || '').trim();
  if (!text) return [];
  const max = Math.max(8, Number(cap.wrap) || 22);
  const lines = [];
  let cur = '';
  for (const w of text.split(/\s+/)) {
    if ((cur + ' ' + w).trim().length > max && cur) { lines.push(cur); cur = w; }
    else cur = (cur ? cur + ' ' : '') + w;
  }
  if (cur) lines.push(cur);

  const total = Math.max(1, Number(cap.duration) || 6);
  let perPage = 3;
  while (lines.length / perPage * 1.2 > total && perPage < 8) perPage += 1;
  const pages = [];
  for (let i = 0; i < lines.length; i += perPage) {
    pages.push(lines.slice(i, i + perPage).join('\\N'));
  }
  if (pages.length <= 1) {
    return [{ words: [], start: 0, end: total, text: pages[0] || '' }];
  }
  const slot = total / pages.length;
  return pages.map((pageText, index) => ({
    words: [],
    start: index * slot,
    end: index === pages.length - 1 ? total : (index + 1) * slot,
    text: pageText,
  }));
}

function shadowTags(tags, dx, dy, color, blur, alpha) {
  let t = tags.replace(/\\pos\((-?[\d.]+),(-?[\d.]+)\)/, (m, x, y) => `\\pos(${Number(x) + dx},${Number(y) + dy})`);
  t += `\\1c${color}\\1a&H${alpha}&`;
  if (blur > 0) t += `\\blur${blur}`;
  return t;
}

function build(cap, W, H, duration) {
  const style = cap.style || 'clean';
  const size = Math.max(14, Math.round((Number(cap.size) || 84) * (Number(cap.scale) || 1)));
  const font = String(cap.font || 'Arial Black').replace(/,/g, ' ');
  const base = assColor(cap.color || '#ffffff', 0);
  const hi = assColor(cap.highlightColor || '#ffd400', 0);
  const outline = assColor(cap.strokeColor || '#000000', 0);
  const boxOp = cap.boxOpacity == null ? 0.85 : Number(cap.boxOpacity);
  const box = assColor(cap.boxColor || '#000000', Math.round((1 - Math.max(0, Math.min(1, boxOp))) * 255));
  const stroke = Math.max(0, Number(cap.stroke == null ? 4 : cap.stroke));

  const shadowOn = !!cap.shadowOn;
  const shColor = assColor(cap.shadowColor || '#000000', 0);
  const shX = Math.round(Number(cap.shadowX) || 0);
  const shY = Math.round(Number(cap.shadowY) || 0);
  const shZ = Math.max(0, Math.round(Number(cap.shadow) || 0));
  const shAlpha = Math.round((1 - Math.max(0, Math.min(1, cap.shadowOpacity == null ? 0.7 : Number(cap.shadowOpacity)))) * 255);

  const isBox = style === 'box' || style === 'highlight';
  const isKaraoke = style === 'karaoke';
  const primary = isKaraoke ? hi : base;
  const secondary = base;

  const x = Math.round(W * (Number(cap.x != null ? cap.x : 50)) / 100);
  const y = Math.round(H * (Number(cap.y != null ? cap.y : 82)) / 100);

  const borderStyle = isBox ? 3 : 1;
  const outlineW = isBox ? Math.round(size * 0.22) : stroke;
  const boxColor = style === 'highlight' ? assColor('#ffd400', 0) : box;

  const header = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${W}`,
    `PlayResY: ${H}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: CF,${font},${size},${primary},${secondary},${outline},${boxColor},-1,0,0,0,100,100,0,0,${borderStyle},${outlineW},0,5,40,40,40,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ].join('\n');

  const chunks = buildChunks({ ...cap, duration });
  const items = [];
  const add = (s, e, text, tags) => items.push({ s, e, text, tags });

  for (const c of chunks) {
    const end = Math.max(c.start + 0.2, c.end);
    const pos = `\\pos(${x},${y})`;

    if (isKaraoke && c.words.length) {
      let text = '';
      for (const w of c.words) {
        const cs = Math.max(1, Math.round((Number(w.end) - Number(w.start)) * 100));
        text += `{\\k${cs}}${esc(w.word)} `;
      }
      add(c.start, end, text.trim(), pos);
      continue;
    }

    if (style === 'typewriter' && c.words.length) {
      let acc = '';
      for (let i = 0; i < c.words.length; i++) {
        const w = c.words[i];
        const next = c.words[i + 1];
        acc = (acc ? acc + ' ' : '') + String(w.word).trim();
        const ws = Math.max(c.start, Number(w.start) || c.start);
        const we = next ? Math.min(end, Math.max(ws + 0.08, Number(next.start) - 0.02)) : end;
        add(ws, we, esc(cap.uppercase ? acc.toUpperCase() : acc), pos);
      }
      continue;
    }

    if ((style === 'word' || style === 'hormozi' || style === 'rainbow') && c.words.length) {
      const palette = ['#ff3b5c', '#ffd400', '#22d3ee', '#3ddc97', '#a970ff'].map((h) => assColor(h));
      for (let i = 0; i < c.words.length; i++) {
        const w = c.words[i];
        const next = c.words[i + 1];
        const ws = Math.max(c.start, Number(w.start) || c.start);
        const we = next
          ? Math.min(end, Math.max(ws + 0.08, Number(next.start) - 0.02))
          : Math.min(end, Math.max(ws + 0.15, Number(w.end) || ws + 0.3) + 0.15);
        const line = c.words.map((word, wi) => {
          const t = esc(cap.uppercase ? String(word.word).toUpperCase() : String(word.word));
          let col;
          if (style === 'rainbow') col = palette[wi % palette.length];
          else if (style === 'hormozi') col = word === w ? base : hi;
          else col = word === w ? hi : base;
          return `{\\1c${col}}${t}{\\1c${base}}`;
        }).join(' ');
        add(ws, we, line, `${pos}\\fad(40,40)`);
      }
      continue;
    }

    const text = c.text || c.words.map((w) => String(w.word).trim()).join(' ');
    const shown = cap.uppercase ? text.toUpperCase() : text;
    let tags = pos;

    if (style === 'pop' || style === 'beast') {
      tags += '\\fad(60,60)\\fscx74\\fscy74\\t(0,110,\\fscx112\\fscy112)\\t(110,220,\\fscx100\\fscy100)';
    } else if (style === 'bounce') {
      tags += `\\fad(60,60)\\move(${x},${y + Math.round(size * 0.5)},${x},${y},0,180)`;
    } else if (style === 'slide') {
      tags += `\\fad(70,70)\\move(${x},${y + Math.round(size * 1.1)},${x},${y},0,220)`;
    } else if (style === 'shake') {
      tags += '\\fad(50,50)\\t(0,90,\\frz3)\\t(90,180,\\frz-2)\\t(180,260,\\frz0)';
    } else if (style === 'neon') {
      tags += '\\fad(120,120)\\blur4';
    } else {
      tags += '\\fad(110,110)';
    }

    add(c.start, end, esc(shown), tags);
  }

  const lines = [];
  for (const it of items) {
    if (shadowOn) {
      const st = shadowTags(it.tags, shX, shY, shColor, shZ, shAlpha);
      lines.push(`Dialogue: 0,${assTime(it.s)},${assTime(it.e)},CF,,0,0,0,,{${st}}${stripTags(it.text)}`);
    }
    lines.push(`Dialogue: 1,${assTime(it.s)},${assTime(it.e)},CF,,0,0,0,,{${it.tags}}${it.text}`);
  }

  return header + '\n' + lines.join('\n') + '\n';
}

module.exports = { build, assColor, assTime };
