import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { Analytics } from '@vercel/analytics/react';
import { createLocale, initialLanguage, initialTheme } from './preferences.js';
import { GUIDE_COPY } from './guide-copy.js';
import './guide.css';

const h = React.createElement;
const SPECIMEN_LANGS = ['zh', 'yue', 'en'];
const INTRO_KEY = 'typefeel.guide.introSeen';
const IS_BRAND_HOST = typeof location !== 'undefined' && /^(?:www\.)?typefeel\.app$/i.test(location.hostname);
const PRACTICE_URL = IS_BRAND_HOST ? 'https://web.typefeel.app' : '/';
const GAME_URL = IS_BRAND_HOST ? 'https://web.typefeel.app/#game' : '/#game';

function resolveWebHref(href) {
  if (href === '/') return PRACTICE_URL;
  if (href === '/#game') return GAME_URL;
  return href;
}

let storage;
try {
  storage = window.localStorage;
} catch {
  storage = { getItem: () => null, setItem() {} };
}

function shouldPlayIntro() {
  try {
    if (window.sessionStorage.getItem(INTRO_KEY)) return false;
    window.sessionStorage.setItem(INTRO_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

const playIntroOnce = shouldPlayIntro();
const locale = createLocale(initialLanguage(storage, navigator.languages || [navigator.language]));
const media = window.matchMedia('(prefers-color-scheme: dark)');
let currentTheme = initialTheme(storage);

function applyTheme() {
  const resolved = currentTheme === 'system' ? (media.matches ? 'dark' : 'light') : currentTheme;
  document.documentElement.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = resolved === 'dark' ? '#18191b' : '#fafafa';
}

function applyLanguage() {
  const lang = locale.getLocale().active;
  const copy = GUIDE_COPY[lang] || GUIDE_COPY.zh;
  document.documentElement.lang = lang === 'zh' ? 'zh-CN' : 'en';
  document.title = copy.pageTitle;
  const desc = document.querySelector('meta[name="description"]');
  if (desc) desc.content = copy.metaDescription;
}

media.addEventListener('change', applyTheme);
locale.subscribe(applyLanguage);
applyTheme();
applyLanguage();

function CopyableCode({ text, copy }) {
  const [state, setState] = React.useState('idle');
  const timerRef = React.useRef(null);

  React.useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  async function handleCopy() {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        setState('copied');
      } else {
        setState('failed');
      }
    } catch {
      setState('failed');
    }
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setState('idle'), 1800);
  }

  const label = state === 'copied' ? copy.copiedLabel : state === 'failed' ? copy.copyFailedLabel : copy.copyLabel;
  return h('div', { className: 'tfg-code-row' },
    h('code', null, text),
    h('button', {
      type: 'button',
      className: 'tfg-copy-btn',
      'data-state': state,
      onClick: handleCopy,
    }, label),
  );
}

function StepList({ steps }) {
  return h('ol', { className: 'tfg-steps' },
    steps.map((step, index) =>
      h('li', { key: step },
        h('span', { className: 'tfg-step-num', 'aria-hidden': true }, `0${index + 1}`),
        h('span', null, step),
      ),
    ),
  );
}

function BrandSpecimen({ copy, specimenLang, onSelectLang }) {
  const sample = copy.specimenSamples[specimenLang] || copy.specimenSamples.zh;
  return h('div', { className: 'tfg-specimen' },
    h('div', { className: 'tfg-specimen-top' },
      h('span', { className: 'tfg-specimen-stat' }, sample.stat),
      h('div', { className: 'tfg-seg', role: 'group', 'aria-label': copy.specimenAria },
        SPECIMEN_LANGS.map(id =>
          h('button', {
            key: id,
            type: 'button',
            className: 'tfg-seg-btn' + (specimenLang === id ? ' active' : ''),
            'aria-pressed': specimenLang === id,
            onClick: () => onSelectLang(id),
          }, copy.specimenSamples[id].label),
        ),
      ),
    ),
    h('div', {
      className: 'tfg-specimen-stage',
      role: 'img',
      'aria-label': `${copy.specimenAria}: ${sample.typed}${sample.active}${sample.rest}`,
    },
      h('div', { className: 'tfg-specimen-line is-context', 'aria-hidden': true }, sample.prev),
      h('div', { className: 'tfg-specimen-line is-active', 'aria-hidden': true },
        h('span', { className: 'tfg-typed' }, sample.typed),
        h('span', { className: 'tfg-active-char' },
          h('span', { className: 'tfg-caret' }),
          sample.hint ? h('span', { className: 'tfg-ruby' }, sample.hint) : null,
          sample.active,
        ),
        h('span', { className: 'tfg-rest' }, sample.rest),
      ),
      h('div', { className: 'tfg-specimen-line is-context', 'aria-hidden': true }, sample.next),
    ),
    h('div', { className: 'tfg-specimen-foot' },
      h('p', { className: 'tfg-specimen-caption' }, copy.specimenCaption),
    ),
  );
}

function PluginSurface({ product, copy }) {
  return h('article', { id: product.id, className: 'tfg-surface' },
    h('div', null,
      h('p', { className: 'tfg-eyebrow-line' }, product.eyebrow),
      h('h3', null, product.name),
      h('p', { className: 'tfg-surface-summary' }, product.summary),
      h('ul', { className: 'tfg-points' },
        product.points.map(point => h('li', { key: point }, point)),
      ),
    ),
    h('div', { className: 'tfg-setup-box' },
      h('p', { className: 'tfg-install-label' }, product.installLabel),
      h('div', { className: 'tfg-code-list' },
        product.codes.map(code => h(CopyableCode, { key: code, text: code, copy })),
      ),
      h(StepList, { steps: product.steps }),
      product.note ? h('p', { className: 'tfg-surface-note' }, product.note) : null,
    ),
    h('div', { className: 'tfg-surface-actions' },
      h('a', {
        className: 'tfg-btn',
        href: product.primaryLink.href,
        target: product.primaryLink.external ? '_blank' : undefined,
        rel: product.primaryLink.external ? 'noreferrer' : undefined,
      }, product.primaryLink.label),
    ),
  );
}

function GuideApp() {
  const [language, setLanguage] = React.useState(() => locale.getLocale().active);
  const [selectedTheme, setSelectedTheme] = React.useState(currentTheme);
  const [specimenLang, setSpecimenLang] = React.useState(() => (locale.getLocale().active === 'en' ? 'en' : 'zh'));

  React.useEffect(() => locale.subscribe(() => {
    const next = locale.getLocale().active;
    setLanguage(next);
  }), []);

  const copy = GUIDE_COPY[language] || GUIDE_COPY.zh;
  const webProduct = copy.products.web;

  function changeLanguage(next) {
    try { storage.setItem('typefeel.language', next); } catch { /* ignore */ }
    locale.setLanguage(next);
    setSpecimenLang(next === 'en' ? 'en' : 'zh');
  }

  function changeTheme(next) {
    currentTheme = next;
    setSelectedTheme(next);
    try { storage.setItem('typefeel.theme', next); } catch { /* ignore */ }
    applyTheme();
  }

  const chevron = h('svg', { className: 'tfg-select-chevron', viewBox: '0 0 12 12', fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, 'aria-hidden': true },
    h('path', { d: 'M3 4.5 6 7.5 9 4.5' }));

  return h('div', { className: 'tfg-shell', 'data-intro': playIntroOnce ? 'play' : 'skip' },
    h('header', { className: 'tfg-header' },
      h('a', { className: 'tfg-brand', href: IS_BRAND_HOST ? '/' : '/guide' },
        h('span', { className: 'tfg-logo', 'aria-hidden': true },
          h('img', { src: '/brand/icons/icon.svg', alt: '', width: 36, height: 36 })),
        h('span', { className: 'tfg-brand-text' },
          h('span', { className: 'tfg-brand-title' }, copy.brandName),
          h('span', { className: 'tfg-brand-sub' }, copy.brandSub),
        ),
      ),
      h('div', { className: 'tfg-header-controls' },
        h('div', { className: 'tfg-seg', role: 'group', 'aria-label': copy.languageLabel },
          [['zh', '中文'], ['en', 'EN']].map(([id, label]) =>
            h('button', {
              key: id,
              type: 'button',
              className: 'tfg-seg-btn' + (language === id ? ' active' : ''),
              'aria-pressed': language === id,
              onClick: () => changeLanguage(id),
            }, label),
          ),
        ),
        h('span', { className: 'tfg-select-wrap' },
          h('select', {
            className: 'tfg-select',
            value: selectedTheme,
            'aria-label': copy.themeLabel,
            onChange: event => changeTheme(event.currentTarget.value),
          },
            h('option', { value: 'system' }, copy.themeSystem),
            h('option', { value: 'light' }, copy.themeLight),
            h('option', { value: 'dark' }, copy.themeDark),
          ),
          chevron,
        ),
        h('a', { className: 'tfg-btn tfg-btn-primary', href: PRACTICE_URL }, copy.openWeb),
      ),
    ),

    h('section', { className: 'tfg-hero' },
      h('div', { className: 'tfg-hero-copy' },
        h('h1', null, copy.heroTitle),
        h('p', { className: 'tfg-lead' }, copy.heroLead),
        h('div', { className: 'tfg-hero-actions' },
          h('a', { className: 'tfg-btn tfg-btn-primary', href: PRACTICE_URL }, copy.heroPrimaryCta),
          h('a', { className: 'tfg-text-link', href: GAME_URL }, copy.heroSecondaryCta),
        ),
      ),
      h(BrandSpecimen, { copy, specimenLang, onSelectLang: setSpecimenLang }),
    ),

    h('section', { className: 'tfg-section', 'aria-labelledby': 'tfg-products-heading' },
      h('div', { className: 'tfg-section-head' },
        h('h2', { id: 'tfg-products-heading' }, copy.productsHeading),
        h('p', null, copy.productsLead),
      ),
      h('div', { className: 'tfg-gateway' },
        h('article', { id: 'web', className: 'tfg-surface tfg-surface-web' },
          h('div', null,
            h('p', { className: 'tfg-eyebrow-line' }, webProduct.eyebrow),
            h('h3', null, webProduct.name),
            h('p', { className: 'tfg-surface-summary' }, webProduct.summary),
            h('ul', { className: 'tfg-points' },
              webProduct.points.map(point => h('li', { key: point }, point)),
            ),
          ),
          h('div', { className: 'tfg-setup-box' },
            h(StepList, { steps: webProduct.steps }),
            h('div', { className: 'tfg-surface-actions' },
              h('a', { className: 'tfg-btn tfg-btn-primary', href: resolveWebHref(webProduct.primaryLink.href) }, webProduct.primaryLink.label),
              h('a', { className: 'tfg-btn', href: resolveWebHref(webProduct.secondaryLink.href) }, webProduct.secondaryLink.label),
            ),
          ),
        ),
        h('div', { className: 'tfg-plugin-pair' },
          h(PluginSurface, { product: copy.products.dsh, copy }),
          h(PluginSurface, { product: copy.products.obsidian, copy }),
        ),
      ),
    ),

    h('section', { className: 'tfg-section', 'aria-labelledby': 'tfg-specs-heading' },
      h('div', { className: 'tfg-section-head' },
        h('h2', { id: 'tfg-specs-heading' }, copy.specsHeading),
      ),
      h('div', { className: 'tfg-table-wrap' },
        h('table', { className: 'tfg-table', 'aria-label': copy.specsAria },
          h('thead', null,
            h('tr', null, copy.specsHeaders.map(header => h('th', { key: header, scope: 'col' }, header))),
          ),
          h('tbody', null,
            copy.specsRows.map(row =>
              h('tr', { key: row[0] },
                h('th', { scope: 'row' }, row[0]),
                row.slice(1).map((cell, index) => h('td', { key: index }, cell)),
              ),
            ),
          ),
        ),
      ),
    ),

    h('footer', { className: 'tfg-colophon' },
      h('ul', { className: 'tfg-facts' },
        copy.colophonFacts.map(fact => h('li', { key: fact }, fact)),
      ),
      h('div', { className: 'tfg-footer-row' },
        h('span', null, `${copy.brandName} · ${copy.brandSub}`),
        h('div', { className: 'tfg-footer-links' },
          copy.footerLinks.map(link =>
            h('a', {
              key: link.href,
              href: resolveWebHref(link.href),
              target: link.external ? '_blank' : undefined,
              rel: link.external ? 'noreferrer' : undefined,
            }, link.label),
          ),
        ),
      ),
    ),
  );
}

createRoot(document.getElementById('app')).render(h(React.Fragment, null, h(GuideApp), h(Analytics)));
