const exportKey = 'data-benchmark-export-key';

async function fontStyles(): Promise<string> {
  const resources = new Map<string, Promise<string>>();
  const embed = (url: string) => {
    if (!resources.has(url)) resources.set(url, (async () => {
      const response = await fetch(url, { cache: 'force-cache', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Font download failed (${response.status}).`);
      const blob = await response.blob();
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Font could not be embedded.'));
        reader.onerror = () => reject(new Error('Font could not be read.'));
        reader.readAsDataURL(blob);
      });
    })());
    return resources.get(url)!;
  };
  // Cross-origin font stylesheets cannot expose cssRules; fetch their public CSS instead.
  const sheets = await Promise.all(Array.from(document.styleSheets, async sheet => {
    if (sheet.href && new URL(sheet.href).origin !== location.origin) {
      const response = await fetch(sheet.href, { cache: 'force-cache', signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`Font stylesheet download failed (${response.status}).`);
      return { text: await response.text(), base: sheet.href };
    }
    return { text: Array.from(sheet.cssRules, rule => rule.cssText).join('\n'), base: sheet.href ?? location.href };
  }));
  const faces = sheets.flatMap(({ text, base }) => Array.from(text.matchAll(/@font-face\s*\{[^}]+\}/g), match => ({ text: match[0], base })));
  return (await Promise.all(faces.map(async ({ text, base }) => {
    for (const match of text.matchAll(/url\(\s*(['"]?)(.*?)\1\s*\)/g)) {
      if (!match[2].startsWith('data:')) text = text.replace(match[0], `url("${await embed(new URL(match[2], base).href)}")`);
    }
    return text;
  }))).join('\n');
}

function included(node: Node): boolean {
  return !(node instanceof Element) || !node.matches(
    '[hidden], .openivm-benchmark[data-active="false"], .transparency-dock-space, [data-benchmark-export-stage], dialog:not([open]), astro-dev-toolbar, script, body > footer',
  );
}

/** Capture the active page without moving live scrollers or expanding virtualized content. */
export async function exportBenchmarkPng(filename: string, href = location.href): Promise<void> {
  const { createContext, destroyContext, domToCanvas } = await import('modern-screenshot');
  await document.fonts.ready;
  const cssText = await fontStyles();
  if (location.href !== href) throw new Error('The view changed during export. Export the current view again.');
  for (const chart of document.querySelectorAll('canvas')) {
    if (!chart.getClientRects().length || chart.closest('[hidden], .openivm-benchmark[data-active="false"]')) continue;
    if (!chart.width || !chart.height) throw new Error('A chart is still loading. Wait for it to finish and try again.');
    const pixels = chart.getContext('2d')?.getImageData(0, 0, chart.width, chart.height).data;
    let painted = false;
    if (pixels) for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) { painted = true; break; }
    if (!painted) throw new Error('A chart has not rendered. No file was downloaded.');
  }
  const originals = new Map<string, HTMLElement>();
  const restores: Array<() => void> = [];
  const warnings: string[] = [];
  const inactiveHeight = Array.from(document.querySelectorAll<HTMLElement>('.openivm-benchmark[data-active="false"]'))
    .reduce((sum, node) => sum + node.getBoundingClientRect().height, 0);
  const main = document.querySelector('main');
  if (!main) throw new Error('The benchmark page is not ready.');
  const width = document.documentElement.clientWidth;
  const active = document.querySelector<HTMLElement>('.openivm-benchmark[data-active="true"]');
  const dock = active?.querySelector<HTMLElement>('.transparency-dock-space.is-visible .transparency-dock');
  const reservedHeight = active?.querySelector('.transparency-dock-space')?.getBoundingClientRect().height ?? 0;
  const height = Math.ceil(main.getBoundingClientRect().bottom + window.scrollY - inactiveHeight - reservedHeight);
  if (width <= 0 || height <= 0 || width > 16_384 || height > 16_384 || width * height > 32_000_000)
    throw new Error('This view is too large to export. Reduce the displayed history or window size and try again.');

  const stage = document.createElement('div');
  stage.className = 'benchmark-shell';
  stage.dataset.benchmarkExportStage = '';
  stage.setAttribute('aria-hidden', 'true');
  stage.inert = true;
  stage.style.cssText = `position:fixed;left:-100000px;top:0;width:${width}px;max-width:none;pointer-events:none`;
  const metadata = document.createElement('div');
  metadata.className = active?.className ?? '';
  metadata.dataset.theme = active?.dataset.theme ?? 'dark';
  metadata.style.minHeight = '0';
  if (dock) {
    const footer = dock.cloneNode(true);
    if (!(footer instanceof HTMLElement)) throw new Error('Run metadata could not be captured.');
    footer.classList.add('benchmark-export-footer');
    footer.querySelectorAll('.transparency-dock-divider,.transparency-dock-toggle').forEach(node => node.remove());
    const expanded = footer.querySelector('.transparency-export-revisions');
    if (expanded) footer.querySelector('.transparency-dock-summary')?.replaceChildren(...expanded.childNodes);
    footer.querySelector('.transparency-dock-content')?.removeAttribute('hidden');
    footer.querySelectorAll('[id]').forEach(node => node.removeAttribute('id'));
    metadata.append(footer);
    stage.append(metadata);
    document.body.append(stage);
  }

  for (const node of document.body.querySelectorAll<HTMLElement>('*')) {
    if (!(node instanceof HTMLElement) || node.closest('[hidden], .openivm-benchmark[data-active="false"], dialog:not([open]), astro-dev-toolbar')) continue;
    const style = getComputedStyle(node);
    if (node.scrollLeft || node.scrollTop || style.position === 'sticky' || node.matches('.frame,select,input,textarea')
      || /(auto|scroll)/.test(`${style.overflowX} ${style.overflowY}`)) {
      const key = String(originals.size);
      const previous = node.getAttribute(exportKey);
      originals.set(key, node);
      node.setAttribute(exportKey, key);
      restores.push(() => previous === null ? node.removeAttribute(exportKey) : node.setAttribute(exportKey, previous));
    }
  }
  let context: Awaited<ReturnType<typeof createContext>> | undefined;
  let footerContext: Awaited<ReturnType<typeof createContext>> | undefined;
  let canvas: HTMLCanvasElement | undefined;
  let footerCanvas: HTMLCanvasElement | undefined;
  try {
    context = await createContext(document.body, {
      width, height, scale: 1,
      style: { margin: '0', overflow: 'hidden' },
      backgroundColor: getComputedStyle(document.body).backgroundColor,
      filter: included,
      font: { cssText },
      fetch: { placeholderImage: '' },
      onCloneEachNode(cloned) {
        if (!(cloned instanceof HTMLElement || cloned instanceof SVGElement)) return;
        if (cloned.matches('[data-export-ignore]')) cloned.style.visibility = 'hidden';
        const key = cloned.getAttribute(exportKey);
        const original = key === null ? undefined : originals.get(key);
        cloned.removeAttribute(exportKey);
        if (!original) return;
        const style = getComputedStyle(original);
        if (original.matches('.frame')) {
          cloned.style.marginInline = 'auto';
        }
        if (original instanceof HTMLSelectElement && cloned instanceof HTMLSelectElement)
          Array.from(cloned.options).forEach((option, index) => option.toggleAttribute('selected', original.options[index].selected));
        if (original instanceof HTMLInputElement && cloned instanceof HTMLInputElement)
          cloned.toggleAttribute('checked', original.checked);
        if (original instanceof HTMLTextAreaElement) cloned.textContent = original.value;
        // Image-mode SVGs use non-overlay scrollbars. Keep the live clipping viewport instead.
        if (/(auto|scroll)/.test(style.overflowX)) cloned.style.overflowX = 'hidden';
        if (/(auto|scroll)/.test(style.overflowY)) cloned.style.overflowY = 'hidden';
        // Transform children rather than scroll the clone: SVG image decoding resets scroll offsets.
        if (original.scrollLeft || original.scrollTop) for (const child of cloned.children) {
          if (child instanceof HTMLElement || child instanceof SVGElement) {
            const transform = child.style.transform === 'none' ? '' : child.style.transform;
            child.style.transform = `translate(${-original.scrollLeft}px, ${-original.scrollTop}px) ${transform}`;
          }
        }
        if (style.position === 'sticky') {
          let ancestor = original.parentElement;
          while (ancestor && ancestor !== document.body) {
            const overflow = getComputedStyle(ancestor);
            if (/(auto|scroll|hidden|overlay)/.test(`${overflow.overflowX} ${overflow.overflowY}`)) break;
            ancestor = ancestor.parentElement;
          }
          if (ancestor && ancestor !== document.body) {
            const table = original.matches('th:first-child,td:first-child') ? original.closest('table') : null;
            const spacing = table ? parseFloat(getComputedStyle(table).borderSpacing) : 0;
            const x = style.left === 'auto' ? 0 : Math.max(0, ancestor.scrollLeft - spacing);
            const y = style.top === 'auto' ? 0 : ancestor.scrollTop;
            const transform = cloned.style.transform === 'none' ? '' : cloned.style.transform;
            cloned.style.transform = `translate(${x}px, ${y}px) ${transform}`;
          }
        }
      },
      onEmbedNode() {
        if (warnings.length) throw new Error(`An image, font, or chart could not be captured: ${warnings[0]}`);
      },
    });
    // The renderer normally substitutes missing assets. Treat its warnings as export failures.
    context.log.warn = (message: unknown) => { warnings.push(String(message)); };
    canvas = await domToCanvas(context);
    if (warnings.length) throw new Error(`The page could not be captured completely: ${warnings[0]}`);
    if (canvas.width !== width || canvas.height !== height) throw new Error('The image dimensions do not match the page.');
    if (dock) {
      const footerHeight = Math.ceil(metadata.getBoundingClientRect().height);
      if (footerHeight <= 0 || height + footerHeight > 16_384 || width * (height + footerHeight) > 32_000_000)
        throw new Error('The complete run metadata is too large to export at this window size.');
      footerContext = await createContext(metadata, {
        width, height: footerHeight, scale: 1, style: { margin: '0' },
        backgroundColor: getComputedStyle(metadata).backgroundColor,
        font: { cssText }, fetch: { placeholderImage: '' },
        filter: included, onCloneEachNode: context.onCloneEachNode,
        onEmbedNode: context.onEmbedNode,
      });
      footerContext.log.warn = context.log.warn;
      footerCanvas = await domToCanvas(footerContext);
      if (warnings.length) throw new Error(`Run metadata could not be captured completely: ${warnings[0]}`);
      const complete = document.createElement('canvas');
      complete.width = width;
      complete.height = height + footerHeight;
      const drawing = complete.getContext('2d');
      if (!drawing) throw new Error('The browser could not render the metadata footer.');
      drawing.drawImage(canvas, 0, 0);
      drawing.drawImage(footerCanvas, 0, height);
      canvas.width = 0; canvas.height = 0;
      canvas = complete;
    }
    const pixels = canvas.getContext('2d')?.getImageData(0, 0, canvas.width, canvas.height).data;
    if (!pixels) throw new Error('The browser could not render the image.');
    let hasContent = false;
    for (let i = 4; i < pixels.length; i += 4) {
      if (pixels[i + 3] && (pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2])) {
        hasContent = true;
        break;
      }
    }
    if (!hasContent) throw new Error('The browser rendered an empty image. No file was downloaded.');
    if (location.href !== href) throw new Error('The view changed during export. Export the current view again.');
    const blob = await new Promise<Blob>((resolve, reject) => canvas!.toBlob(
      value => value ? resolve(value) : reject(new Error('PNG encoding failed.')), 'image/png',
    ));
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.download = filename;
    link.href = url;
    document.body.append(link);
    try { link.click(); } finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  } finally {
    if (context) destroyContext(context);
    if (footerContext) destroyContext(footerContext);
    if (canvas) { canvas.width = 0; canvas.height = 0; }
    if (footerCanvas) { footerCanvas.width = 0; footerCanvas.height = 0; }
    restores.forEach(restore => restore());
    stage.remove();
  }
}
