// Price-vs-images explorer for the pricing page.
//
// Reads its data from the <table> inside the "How we checked this" panel rather than
// carrying its own copy. That table is the single source of truth: a reader auditing the
// figures and the plot drawn above them can never disagree, and with JavaScript off the
// data is still there as a plain HTML table for people, crawlers and assistants.
//
// Nothing here invents a number. Every value comes from a data-price / data-images
// attribute on a real row, and rows without both are simply not plotted — they stay in
// the table marked "not stated", which is the honest reason they're missing.

(function () {
  const section = document.querySelector('.market-range');
  if (!section) return;

  const slider = document.getElementById('budgetSlider');
  const out = document.getElementById('budgetOut');
  const readout = document.getElementById('budgetReadout');
  const plotHost = document.getElementById('marketPlot');
  const rowsBody = document.getElementById('marketRows');
  if (!slider || !plotHost || !rowsBody) return;

  // --- read the table ---------------------------------------------------
  const records = Array.from(rowsBody.querySelectorAll('tr')).map((tr) => {
    const priceCell = tr.querySelector('[data-price]');
    const imagesCell = tr.querySelector('[data-images]');
    return {
      label: (tr.cells[0]?.textContent || '').trim(),
      price: priceCell ? Number(priceCell.dataset.price) : null,
      images: imagesCell ? Number(imagesCell.dataset.images) : null,
      isUs: tr.classList.contains('market-row-us'),
      usLabel: tr.dataset.usLabel || 'Wailea Photo',
      row: tr,
    };
  });

  // Only rows publishing BOTH figures can be placed on a price-vs-images plot.
  const plotted = records.filter((r) => Number.isFinite(r.price) && Number.isFinite(r.images));
  const us = plotted.find((r) => r.isUs);
  if (!us || plotted.length < 2) return;

  const fmt = (n) => `$${Number(n).toLocaleString('en-US')}`;

  // Wording can be overridden per page (the wedding cost guide compares packages, not
  // sessions) via data attributes on the section; defaults match the pricing page.
  const noun = section.dataset.noun || 'sessions';
  const entity = section.dataset.entity || 'Photographer';
  const subject = section.dataset.subject || 'Maui session prices';
  // data-ours="typical": our figure is a measured median of delivered galleries, not a
  // published minimum, so it is worded that way and never written with a "+".
  const typical = section.dataset.ours === 'typical';
  const oursText = typical ? `typically ${us.images} images` : `${us.images}+`;

  // --- geometry ---------------------------------------------------------
  const PAD = { top: 26, right: 18, bottom: 34, left: 44 };
  const minPrice = Math.min(...plotted.map((r) => r.price));
  const maxPrice = Math.max(...plotted.map((r) => r.price));
  const maxImages = Math.max(...plotted.map((r) => r.images));
  const yStep = maxImages > 80 ? 25 : 10;
  const yTop = Math.ceil((maxImages + 6) / yStep) * yStep;

  let geom = null, touched = false;
  function render(budget) {
    const w = Math.max(320, plotHost.clientWidth || 560);
    const h = Math.round(Math.min(340, Math.max(230, w * 0.52)));
    const innerW = w - PAD.left - PAD.right;
    const innerH = h - PAD.top - PAD.bottom;

    const x = (p) => PAD.left + ((p - minPrice) / (maxPrice - minPrice)) * innerW;
    const y = (i) => PAD.top + innerH - (i / yTop) * innerH;

    const parts = [];
    parts.push(
      `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" role="img" ` +
      `aria-label="Published ${subject} plotted against the number of edited images included. ` +
      `Wailea Photo is at ${fmt(us.price)} for ${us.images} images.">`
    );

    // horizontal gridlines + y labels
    for (let i = 0; i <= yTop; i += yStep) {
      parts.push(
        `<line x1="${PAD.left}" y1="${y(i)}" x2="${w - PAD.right}" y2="${y(i)}" class="mp-grid"/>`,
        `<text x="${PAD.left - 8}" y="${y(i) + 4}" class="mp-axis mp-axis-y">${i}</text>`
      );
    }

    // x axis labels at the ends
    parts.push(
      `<text x="${PAD.left}" y="${h - 12}" class="mp-axis">${fmt(minPrice)}</text>`,
      `<text x="${w - PAD.right}" y="${h - 12}" class="mp-axis mp-axis-end">${fmt(maxPrice)}</text>`,
      `<text x="${PAD.left - 34}" y="${PAD.top - 15}" class="mp-axis">images</text>`
    );

    // budget line
    const bx = x(Math.min(Math.max(budget, minPrice), maxPrice));
    parts.push(
      `<line x1="${bx}" y1="${PAD.top - 6}" x2="${bx}" y2="${PAD.top + innerH}" class="mp-budget"/>`,
      `<text x="${bx}" y="${PAD.top - 9}" class="mp-budget-label" text-anchor="middle">${fmt(budget)}</text>`,
      // drag handle on the line: a nudge that the line moves
      `<g class="mp-handle${touched ? '' : ' mp-nudge'}" transform="translate(${bx} ${PAD.top + innerH - 16})" aria-hidden="true">` +
        `<rect x="-26" y="-11" width="52" height="22" rx="11"/>` +
        `<path d="M-9 -5 L-16 0 L-9 5 Z M9 -5 L16 0 L9 5 Z"/>` +
        `<line x1="0" y1="-5" x2="0" y2="5"/></g>`
    );
    geom = { innerW, minPrice, maxPrice, left: PAD.left, w };

    // dots — anything over budget dims rather than disappearing, so the shape of the
    // whole market stays visible while the affordable part is picked out.
    plotted.forEach((r) => {
      const affordable = r.price <= budget;
      const cls = [
        'mp-dot',
        r.isUs ? 'mp-dot-us' : '',
        affordable ? '' : 'mp-dot-out',
      ].filter(Boolean).join(' ');
      parts.push(
        `<circle cx="${x(r.price)}" cy="${y(r.images)}" r="${r.isUs ? 8 : 5.5}" class="${cls}">` +
        `<title>${r.isUs ? r.usLabel : entity + ' ' + r.label} — ${fmt(r.price)}, ${r.images} edited images</title>` +
        `</circle>`
      );
    });

    // label our dot(s) — a page may plot more than one of our offers
    plotted.filter((r) => r.isUs).forEach((r) => {
      parts.push(
        `<text x="${x(r.price)}" y="${y(r.images) - 15}" class="mp-us-label" text-anchor="middle">${r.usLabel}</text>`
      );
    });

    parts.push('</svg>');
    plotHost.innerHTML = parts.join('');
  }

  // --- readout ----------------------------------------------------------
  function describe(budget) {
    const inReach = plotted.filter((r) => r.price <= budget);
    const others = inReach.filter((r) => !r.isUs);
    const weFit = us.price <= budget;

    if (!inReach.length) {
      // There may well be cheaper sessions than anything on the plot — they just don't
      // say how many edited images you get, so they can't be placed on it. Saying
      // "nothing is available" here would be flatly untrue; this says what's actually so.
      const cheapestOverall = records
        .filter((r) => Number.isFinite(r.price))
        .reduce((a, b) => (b.price < a.price ? b : a));
      const cheaperUnpriced = records.filter(
        (r) => Number.isFinite(r.price) && !Number.isFinite(r.images) && r.price <= budget
      ).length;
      if (cheaperUnpriced) {
        return `At ${fmt(budget)}, the only Maui ${noun} we found in reach don't publish how many ` +
          `edited images you receive, so they can't be compared here. The cheapest that does is ` +
          `${fmt(minPrice)}. Ours is ${fmt(us.price)} for ${oursText}.`;
      }
      return `Nothing we found is published below ${fmt(budget)} — the lowest price on Maui we ` +
        `could find is ${fmt(cheapestOverall.price)}.`;
    }
    const theirs = plotted.filter((r) => !r.isUs).length;
    if (!weFit) {
      if (!others.length) {
        return `At ${fmt(budget)}, nothing published that includes photographs is in reach. Ours is ${fmt(us.price)} for ${oursText}.`;
      }
      const best = others.reduce((a, b) => (b.images > a.images ? b : a));
      return `At ${fmt(budget)}, ${others.length} of the ${theirs} other published ${noun} are in reach. ` +
        `The most edited images any of them includes is ${best.images}. ` +
        `Ours is ${fmt(us.price)} for ${oursText}.`;
    }
    const bestOther = others.length ? others.reduce((a, b) => (b.images > a.images ? b : a)) : null;
    const lead = bestOther ? us.images - bestOther.images : null;
    if (typical && bestOther) {
      return `At ${fmt(budget)}, ${others.length} of the ${theirs} other published ${noun} are in reach, and so is ours. ` +
        `The most edited images any of them publishes is ${bestOther.images}; our typical half-hour gallery is ${us.images}.`;
    }
    let text = `At ${fmt(budget)}, ${others.length} of the ${theirs} other published ${noun} are in reach, and so is ours.`;
    if (bestOther && bestOther.images === 0) {
      text += ` None of them includes any photographs; ours includes ${us.images}+.`;
    } else if (bestOther && lead > 0) {
      text += ` The next most generous includes ${bestOther.images} edited images; ours includes ${us.images}+ — ${lead} more.`;
    } else if (bestOther) {
      text += ` The most edited images any of them includes is ${bestOther.images}.`;
    }
    return text;
  }

  function update() {
    const budget = Number(slider.value);
    if (out) out.textContent = fmt(budget);
    if (readout) readout.textContent = describe(budget);
    render(budget);
    // Track the fill so the slider reads as a gauge rather than a bare control.
    const pct = ((budget - slider.min) / (slider.max - slider.min)) * 100;
    slider.style.setProperty('--fill', pct + '%');
    // Highlight the matching rows in the table below.
    records.forEach((r) => {
      if (!Number.isFinite(r.price)) return;
      r.row.classList.toggle('market-row-out', r.price > budget);
    });
  }

  slider.addEventListener('input', () => { touched = true; section.classList.add('market-touched'); update(); });
  // drag (or tap) anywhere on the plot to move the budget line
  let dragging = false;
  const fromPointer = (e) => {
    if (!geom) return;
    const r = plotHost.getBoundingClientRect();
    const px = (e.clientX - r.left) * (geom.w / r.width);
    const price = geom.minPrice + ((px - geom.left) / geom.innerW) * (geom.maxPrice - geom.minPrice);
    const v = Math.round(Math.min(Number(slider.max), Math.max(Number(slider.min), price)));
    if (String(v) !== slider.value) { slider.value = v; touched = true; section.classList.add('market-touched'); update(); }
  };
  plotHost.addEventListener('pointerdown', (e) => { dragging = true; plotHost.setPointerCapture(e.pointerId); fromPointer(e); });
  plotHost.addEventListener('pointermove', (e) => { if (dragging) fromPointer(e); });
  ['pointerup', 'pointercancel'].forEach((ev) => plotHost.addEventListener(ev, () => { dragging = false; }));
  window.addEventListener('resize', () => render(Number(slider.value)), { passive: true });
  update();
})();
