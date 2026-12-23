export interface Mark {
  el: Element;
  label: string;
  bad?: boolean;
  /** Leave this one out of the path. */
  apart?: boolean;
}

/** Draws boxes, and optionally a path between them, over the page without changing it. */
export function drawMarks(marks: Mark[], path = false) {
  document.querySelector('breakmyui-marks')?.remove();
  if (!marks.length) return;
  const host = document.createElement('breakmyui-marks');
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host { position: absolute; left: 0; top: 0; direction: ltr; pointer-events: none; z-index: 2147483646; }
    svg { position: absolute; left: 0; top: 0; overflow: visible; }
    line { stroke: #17201c; stroke-width: 1.5; stroke-dasharray: 4 3; paint-order: stroke; filter: drop-shadow(0 0 1px #fff); }
    div { position: absolute; box-sizing: border-box; border: 2px solid #17201c; border-radius: 3px; box-shadow: 0 0 0 1px #fff; }
    div.bad { border-color: #b3261e; }
    span { position: absolute; left: -2px; bottom: 100%; padding: 0 5px; background: #17201c; color: #fff; font: 600 11px/16px system-ui, sans-serif; white-space: nowrap; border-radius: 3px 3px 0 0; }
    .bad span { background: #b3261e; }`);
  shadow.adoptedStyleSheets = [sheet];
  const boxes = marks.map(({ el, label, bad }) => {
    const r = el.getBoundingClientRect();
    const box = document.createElement('div');
    if (bad) box.className = 'bad';
    const place = { left: r.left + scrollX, top: r.top + scrollY, width: Math.max(r.width, 6), height: Math.max(r.height, 6) };
    for (const [name, value] of Object.entries(place)) box.style.setProperty(name, `${value}px`);
    const tag = document.createElement('span');
    tag.textContent = label;
    box.append(tag);
    return { box, x: place.left + place.width / 2, y: place.top + place.height / 2 };
  });
  if (path) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    const steps = boxes.filter((_, i) => !marks[i]!.apart);
    steps.slice(1).forEach((to, i) => {
      const line = document.createElementNS(ns, 'line');
      for (const [k, v] of Object.entries({ x1: steps[i]!.x, y1: steps[i]!.y, x2: to.x, y2: to.y })) line.setAttribute(k, String(v));
      svg.append(line);
    });
    shadow.append(svg);
  }
  shadow.append(...boxes.map((b) => b.box));
  document.documentElement.append(host);
}
