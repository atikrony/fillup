// FillUp content script: field detection, filling, and login capture.
// It runs in Chrome's isolated world, so page scripts cannot see these functions or the data
// passed to them. It never holds the vault; the background sends one item at a time when the
// user asks to fill, and only to documents on the page's own site.
(() => {
  const VERSION = (() => {
    try {
      return chrome.runtime.getManifest().version;
    } catch {
      return '';
    }
  })();
  if (window.__fillup && window.__fillup.version === VERSION) return;

  // ─────────────── DOM helpers (prototype calls so page markup can't shadow them) ───────────────

  const QSA = { 1: Element.prototype.querySelectorAll, 9: Document.prototype.querySelectorAll, 11: DocumentFragment.prototype.querySelectorAll };
  const qsa = (root, sel) => (QSA[root.nodeType] || QSA[1]).call(root, sel);
  const getAttr = (el, name) => Element.prototype.getAttribute.call(el, name);
  const shadowOf = Object.getOwnPropertyDescriptor(Element.prototype, 'shadowRoot').get;
  const baseUri = () => Object.getOwnPropertyDescriptor(Node.prototype, 'baseURI').get.call(document);

  function collect(root, selector, out = []) {
    for (const el of qsa(root, selector)) out.push(el);
    for (const el of qsa(root, '*')) {
      const sr = shadowOf.call(el);
      if (sr) collect(sr, selector, out);
    }
    return out;
  }

  const parentOf = (n) => n.parentElement || (n.getRootNode && n.getRootNode().host) || null;
  const docOrder = (a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1);

  const VIS_OPTS = { opacityProperty: true, visibilityProperty: true, checkOpacity: true, checkVisibilityCSS: true, contentVisibilityAuto: true };

  function clipPathHides(cp) {
    if (!cp || cp === 'none') return false;
    const inset = /inset\(\s*([\d.]+)%/.exec(cp);
    if (inset && parseFloat(inset[1]) >= 50) return true;
    if (/^(circle|ellipse)\(\s*0(px)?[\s)]/.test(cp)) return true;
    return /^polygon\((\s*0(px|%)?\s+0(px|%)?\s*,?)+\)$/.test(cp);
  }

  // A field counts as visible only if a person could actually see it. Invisible fields are never
  // filled, so a form that shows only "email" cannot quietly collect your address or birthday.
  function isVisible(el) {
    if (el.disabled || el.closest('[inert]')) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility(VIS_OPTS)) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 8) return false; // too small for a person to use
    const root = document.documentElement;
    const pageW = Math.max(root.scrollWidth, innerWidth);
    const pageH = Math.max(root.scrollHeight, innerHeight);
    if (rect.right + scrollX <= 0 || rect.bottom + scrollY <= 0 || rect.left + scrollX >= pageW || rect.top + scrollY >= pageH) {
      return false;
    }
    const box = { l: rect.left, t: rect.top, r: rect.right, b: rect.bottom };
    let opacity = 1;
    for (let n = el, depth = 0; n && n.nodeType === 1 && depth < 80; n = parentOf(n), depth++) {
      const s = getComputedStyle(n);
      opacity *= parseFloat(s.opacity);
      const f = /opacity\(\s*([\d.]+)(%?)\s*\)/.exec(s.filter || '');
      if (f) opacity *= parseFloat(f[1]) / (f[2] ? 100 : 1);
      if (opacity < 0.1) return false;
      if (/^rect\(0px,?\s*0px,?\s*0px,?\s*0px\)$/.test(s.clip) || clipPathHides(s.clipPath)) return false;
      if (n !== el) {
        const clipX = s.overflowX === 'hidden' || s.overflowX === 'clip';
        const clipY = s.overflowY === 'hidden' || s.overflowY === 'clip';
        if (clipX || clipY) {
          const r = n.getBoundingClientRect();
          if (clipX) { box.l = Math.max(box.l, r.left); box.r = Math.min(box.r, r.right); }
          if (clipY) { box.t = Math.max(box.t, r.top); box.b = Math.min(box.b, r.bottom); }
          if (box.r - box.l < 10 || box.b - box.t < 8) return false;
        }
      }
    }
    return true;
  }

  const TEXTISH = new Set(['text', 'email', 'tel', 'number', 'date']);
  const isTextLike = (el) => el instanceof HTMLInputElement && ['text', 'email', 'tel'].includes(el.type);

  function setValue(el, value) {
    const proto =
      el instanceof HTMLSelectElement ? HTMLSelectElement.prototype
        : el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype
          : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value').set;
    el.dispatchEvent(new FocusEvent('focus'));
    el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    setter.call(el, value);
    // Events let React, Vue, Angular and others pick up the change.
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new FocusEvent('blur'));
    el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  }

  function labelText(el) {
    const parts = [];
    if (el.labels) el.labels.forEach((l) => parts.push(l.textContent));
    const ids = getAttr(el, 'aria-labelledby');
    if (ids) {
      const root = el.getRootNode();
      ids.split(/\s+/).forEach((id) => {
        const n = (root.getElementById && root.getElementById(id)) || document.getElementById(id);
        if (n) parts.push(n.textContent);
      });
    }
    if (!parts.length) {
      // Bare text right before the field, but not a label or container that belongs to another control.
      const prev = el.previousElementSibling;
      if (
        prev && /^(LABEL|SPAN|DIV|P|B|STRONG)$/.test(prev.tagName) && prev.textContent.length < 60 &&
        !qsa(prev, 'input, select, textarea').length && !(prev.tagName === 'LABEL' && prev.control && prev.control !== el)
      ) {
        parts.push(prev.textContent);
      }
    }
    return parts.join(' ');
  }

  const clean = (s) => String(s || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_\[\].]+/g, ' ')
    .toLowerCase()
    .trim();

  // Each source that can describe a field, most trustworthy first.
  function describeParts(el) {
    return [
      labelText(el), getAttr(el, 'aria-label'), getAttr(el, 'placeholder'),
      getAttr(el, 'name'), getAttr(el, 'id'), getAttr(el, 'title'), getAttr(el, 'data-testid')
    ].map(clean).filter(Boolean);
  }

  const describe = (el) => [getAttr(el, 'autocomplete'), ...describeParts(el)].map(clean).join(' ');

  // ─────────────── identity field classification ───────────────

  const AUTOCOMPLETE = {
    'name': 'fullName', 'given-name': 'firstName', 'additional-name': 'middleName', 'family-name': 'lastName',
    'honorific-prefix': 'title', 'email': 'email', 'tel': 'phone', 'tel-national': 'phone', 'tel-local': 'phone',
    'organization': 'company', 'street-address': 'streetAddress', 'address-line1': 'address1',
    'address-line2': 'address2', 'address-level2': 'city', 'address-level1': 'state', 'postal-code': 'zip',
    'country': 'country', 'country-name': 'country', 'bday': 'birthday', 'bday-day': 'bdayDay',
    'bday-month': 'bdayMonth', 'bday-year': 'bdayYear', 'username': 'skip', 'new-password': 'skip',
    'current-password': 'skip', 'one-time-code': 'skip', 'cc-name': 'skip', 'cc-number': 'skip',
    'cc-exp': 'skip', 'cc-csc': 'skip'
  };

  // First match wins, so order matters. English and German terms.
  const RULES = [
    ['skip', /search|suche|captcha|coupon|promo|voucher|gutschein|cvv|cvc|iban|\bbic\b|\botp\b|one.?time|card.?num|kartennummer|user.?name|benutzername|\blogin\b/],
    ['email', /e-?mail|courriel/],
    ['birthday', /birth|bday|\bdob\b|geburt/],
    ['title', /salutation|anrede|honorific/],
    ['firstName', /first.?name|\bfname\b|given.?name|vorname|forename|pr[eé]nom/],
    ['middleName', /middle.?name|\bmname\b/],
    ['lastName', /last.?name|\blname\b|surname|family.?name|nachname|zuname|\bnom\b/],
    ['company', /company|organi[sz]ation|firma|firmenname|unternehmen|business.?name/],
    ['phone', /phone|\btel\b|telefon|mobile|mobil|handy|\bcell/],
    ['zip', /\bzip|postal|post.?code|postleitzahl|\bplz\b/],
    ['houseNumber', /house.?(no|num|nr)|hausnummer|hausnr|haus.?nr|street.?(no|num)|building.?num|\bhnr\b|\bnr\b/],
    ['address2', /(address|addr|line|adresse).?2|apartment|\bapt\b|suite|adresszusatz|zusatz|\bunit\b/],
    ['address1', /address|street|stra(ss|ß)e|\baddr|anschrift|adresse|line.?1/],
    ['city', /city|town|\bort\b|wohnort|stadt|locality|suburb/],
    ['country', /country|\bland\b|nation/],
    ['state', /state|province|region|county|bundesland|prefecture/],
    ['fullName', /full.?name|\bname\b|your.?name|vollst[aä]ndiger/]
  ];

  function classify(el) {
    const ac = (getAttr(el, 'autocomplete') || '').toLowerCase().trim().split(/\s+/).pop();
    if (ac && AUTOCOMPLETE[ac]) return AUTOCOMPLETE[ac];
    if (el.type === 'email') return 'email';
    if (el.type === 'tel') return 'phone';
    const parts = describeParts(el);
    if (RULES[0][1].test(parts.join(' '))) return 'skip';
    for (const part of parts) {
      for (const [field, re] of RULES) if (re.test(part)) return field;
    }
    return null;
  }

  function formatBirthday(iso, el) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return iso;
    const [, y, mo, d] = m;
    if (el.type === 'date') return iso;
    const hint = `${getAttr(el, 'placeholder') || ''} ${describe(el)}`.toLowerCase();
    const lang = document.documentElement.lang || '';
    if (/mm\/dd/.test(hint)) return `${mo}/${d}/${y}`;
    if (/dd\/mm|tt\/mm/.test(hint)) return `${d}/${mo}/${y}`;
    if (/yyyy-mm|jjjj-mm/.test(hint)) return iso;
    if (/dd\.mm|tt\.mm/.test(hint) || /^(de|at|ch)/i.test(lang)) return `${d}.${mo}.${y}`;
    if (/^en-us/i.test(lang)) return `${mo}/${d}/${y}`;
    return `${d}.${mo}.${y}`;
  }

  function identityValue(field, p, el, separateHouseNumber) {
    const streetLine = separateHouseNumber ? p.street : [p.street, p.houseNumber].filter(Boolean).join(' ');
    const bday = /^(\d{4})-(\d{2})-(\d{2})$/.exec(p.birthday || '');
    switch (field) {
      case 'fullName': return [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ');
      case 'address1': return streetLine;
      case 'streetAddress':
        return [[p.street, p.houseNumber].filter(Boolean).join(' '), p.address2]
          .filter(Boolean).join(el instanceof HTMLTextAreaElement ? '\n' : ', ');
      case 'birthday': return formatBirthday(p.birthday, el);
      case 'bdayDay': return bday ? bday[3] : '';
      case 'bdayMonth': return bday ? bday[2] : '';
      case 'bdayYear': return bday ? bday[1] : '';
      default: return typeof p[field] === 'string' ? p[field] : '';
    }
  }

  // Makes a value fit number fields and maxlength. Returns '' if it can't fit without changing
  // its meaning, so a field is skipped rather than filled with a truncated phone number.
  function fitValue(el, value) {
    if (el.type === 'number') value = value.replace(/[^\d]/g, '');
    const max = el.maxLength;
    if (max > 0 && value.length > max) {
      const compact = value.replace(/[\s()-]/g, '');
      value = compact.length <= max ? compact : '';
    }
    return value;
  }

  const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();

  function chooseOption(sel, value) {
    const v = norm(value);
    if (!v) return null;
    const opts = [...sel.options].filter((o) => !o.disabled);
    const n = /^\d+$/.test(v) ? String(Number(v)) : null;
    return (
      opts.find((o) => norm(o.value) === v || norm(o.text) === v) ||
      (n && opts.find((o) => String(Number(o.value)) === n || String(Number(o.text)) === n)) ||
      (v.length >= 2 && opts.find((o) => norm(o.text).startsWith(v))) ||
      (v.length >= 3 && opts.find((o) => norm(o.text).includes(v)))
    ) || null;
  }

  function identityFields() {
    return collect(document, 'input, select, textarea')
      .filter((el) => {
        if (el instanceof HTMLInputElement && !TEXTISH.has(el.type)) return false;
        return !el.readOnly && isVisible(el);
      })
      .map((el) => ({ el, field: classify(el) }))
      .filter((x) => x.field && x.field !== 'skip');
  }

  function fillIdentity(profile) {
    const fields = identityFields();
    // Separate house-number field in the same form? Then the street field gets only the street.
    const formsWithHouseNo = new Set(fields.filter((x) => x.field === 'houseNumber').map((x) => x.el.form));
    let count = 0;
    for (const { el, field } of fields) {
      const value = identityValue(field, profile, el, formsWithHouseNo.has(el.form));
      if (!value) continue;
      if (el instanceof HTMLSelectElement) {
        const opt = chooseOption(el, value);
        if (!opt) continue;
        setValue(el, opt.value);
        count++;
        continue;
      }
      const fitted = fitValue(el, value);
      if (!fitted) continue;
      setValue(el, fitted);
      if (el.value) count++;
    }
    return count;
  }

  // ─────────────── login filling ───────────────

  const USERNAME_RE = /user|login|e-?mail|account|benutzer|anmelde|konto|kennung|identifier/;

  function isUsernameLike(el) {
    if (!isTextLike(el)) return false;
    if (/\b(username|email)\b/.test((getAttr(el, 'autocomplete') || '').toLowerCase())) return true;
    const d = describe(el);
    return el.type === 'email' || (USERNAME_RE.test(d) && !/search|suche/.test(d));
  }

  // The username field for a password field: same form only (or, without a form, only fields
  // before it), preferring an explicit autocomplete hint, then the nearest field before it.
  function findUsernameField(pw, inputs, requireValue = false) {
    const pos = (i) => inputs.indexOf(i);
    const idx = pos(pw);
    const candidates = inputs.filter((i) => i !== pw && isTextLike(i) && (!requireValue || i.value) &&
      (pw.form ? i.form === pw.form : !i.form && pos(i) < idx));
    const before = candidates.filter((i) => pos(i) < idx).reverse(); // nearest first
    const explicit = (i) => /\b(username|email)\b/.test((getAttr(i, 'autocomplete') || '').toLowerCase());
    return before.find(explicit) || candidates.find(explicit) || before.find(isUsernameLike) || before[0] ||
      candidates.find(isUsernameLike) || null;
  }

  function loginTargets() {
    const inputs = collect(document, 'input').filter((i) => !i.readOnly && isVisible(i));
    const passwords = inputs.filter((i) => i.type === 'password');
    const pairs = [];
    const doneForms = new Set();
    for (const pw of passwords) {
      if (doneForms.has(pw.form)) continue; // only the first password field per form
      doneForms.add(pw.form);
      pairs.push({ pw, user: findUsernameField(pw, inputs) });
    }
    if (!pairs.length) {
      // Two-step logins: the first page only asks for the username or email. Prefer fields that
      // say so explicitly over any email box (such as a newsletter signup in the footer).
      const ac = (i) => (getAttr(i, 'autocomplete') || '').toLowerCase();
      const user = inputs.find((i) => isTextLike(i) && /\busername\b/.test(ac(i))) ||
        inputs.find((i) => isTextLike(i) && /user|login|identifier|benutzer|anmelde|kennung/.test(describe(i))) ||
        inputs.find(isUsernameLike);
      if (user) pairs.push({ pw: null, user });
    }
    return pairs;
  }

  function fillLogin({ username, password }) {
    let count = 0;
    for (const { pw, user } of loginTargets()) {
      if (user && username) { setValue(user, username); count++; }
      if (pw && password) { setValue(pw, password); count++; }
    }
    return count;
  }

  // ─────────────── insecure form detection ───────────────

  const isLoopback = (h) => /^(localhost|.+\.localhost|127(\.\d{1,3}){3}|\[::1\])$/i.test(h);
  const isSecureHere = () => location.protocol === 'https:' || isLoopback(location.hostname);

  // True if the field's form would submit over plain http.
  function postsInsecurely(el) {
    const form = el.form;
    if (!form) return false;
    const targets = [getAttr(form, 'action')];
    for (const b of qsa(form, '[formaction]')) targets.push(getAttr(b, 'formaction'));
    return targets.some((a) => {
      if (a == null) return false;
      try {
        const u = new URL(a, baseUri());
        return u.protocol === 'http:' && !isLoopback(u.hostname);
      } catch {
        return false;
      }
    });
  }

  function probe(kind) {
    if (!isSecureHere()) return false; // the background already warns about the page itself
    const els = kind === 'login'
      ? loginTargets().flatMap(({ pw, user }) => [pw, user]).filter(Boolean)
      : identityFields().map((x) => x.el);
    return els.some(postsInsecurely);
  }

  window.__fillup = {
    version: VERSION,
    fill(kind, payload) {
      try {
        if (kind === 'login') return fillLogin(payload || {});
        if (kind === 'identity') return fillIdentity(payload || {});
      } catch (e) {
        console.debug('[FillUp]', e);
      }
      return 0;
    },
    probe(kind) {
      try {
        return probe(kind);
      } catch {
        return false;
      }
    }
  };

  // ─────────────── capture logins to offer "Save?" ───────────────

  if (!/^https?:$/.test(location.protocol)) return;

  // Only passwords a person actually typed (or pasted) are offered for saving. A value set by a
  // script has no trusted input event, so a page cannot plant a fake "update password" prompt.
  const typedValue = new WeakMap();
  const typedPasswords = new Set();
  let lastTypedText = null;
  let lastSent = '';

  const pathTarget = (e) => {
    const path = e.composedPath();
    return path.length ? path[0] : e.target;
  };

  document.addEventListener('input', (e) => {
    if (!e.isTrusted) return;
    const t = pathTarget(e);
    if (!(t instanceof HTMLInputElement)) return;
    if (t.type === 'password') {
      typedValue.set(t, t.value);
      typedPasswords.add(t);
    } else if (isTextLike(t)) {
      typedValue.set(t, t.value);
      lastTypedText = t;
    }
  }, true);

  function capture(form) {
    try {
      const typed = [...typedPasswords].filter((i) => i.value && typedValue.get(i) === i.value);
      if (!typed.length) return;
      let scope = form ? typed.filter((i) => i.form === form) : [];
      if (!scope.length) scope = typed.filter((i) => i.isConnected);
      if (!scope.length) scope = typed;
      scope.sort(docOrder);

      // Sign-up and change-password forms: prefer the "new password" field, or the last of a
      // matching new/confirm pair.
      const n = scope.length;
      const marked = scope.filter((i) => (getAttr(i, 'autocomplete') || '').toLowerCase() === 'new-password');
      const pw = marked.length ? marked[marked.length - 1]
        : n >= 2 && scope[n - 1].value === scope[n - 2].value ? scope[n - 1] : scope[0];

      let username = '';
      if (scope[0].isConnected) {
        const user = findUsernameField(scope[0], collect(document, 'input'), true);
        if (user) username = user.value;
      }
      if (!username && lastTypedText && lastTypedText.value && isUsernameLike(lastTypedText)) {
        username = lastTypedText.value; // multi-step logins: username typed on an earlier step
      }

      const sig = `${username}\u0000${pw.value}`;
      if (sig === lastSent) return;
      lastSent = sig;
      chrome.runtime.sendMessage({ type: 'fillup:captured', username, password: pw.value }).catch(() => {});
    } catch {
      /* extension reloaded or the page is unusual */
    }
  }

  const SUBMIT_TEXT = /log.?in|sign.?in|sign.?up|anmelden|einloggen|registrier|register|continue|weiter|next|submit|senden|save|speichern|create|erstellen|best[aä]tigen|confirm/i;

  document.addEventListener('submit', (e) => {
    const f = pathTarget(e);
    capture(f instanceof HTMLFormElement ? f : null);
  }, true);

  document.addEventListener('click', (e) => {
    if (!e.isTrusted) return;
    const t = pathTarget(e);
    const btn = t instanceof Element && t.closest('button, input[type=submit], input[type=button], input[type=image], [role=button], a');
    if (!btn) return;
    const text = `${btn.textContent || ''} ${btn.value || ''} ${getAttr(btn, 'aria-label') || ''} ${getAttr(btn, 'id') || ''}`;
    const isSubmit = (btn instanceof HTMLButtonElement || btn instanceof HTMLInputElement) && btn.type === 'submit';
    if (isSubmit || SUBMIT_TEXT.test(text)) capture(btn.form || btn.closest('form'));
  }, true);

  document.addEventListener('keydown', (e) => {
    if (!e.isTrusted || e.key !== 'Enter') return;
    const t = pathTarget(e);
    if (t instanceof HTMLInputElement && (t.type === 'password' || isTextLike(t))) capture(t.form);
  }, true);

  // ─────────────── save bar (top frame only) ───────────────

  if (window !== window.top) return;

  const BAR_CSS = `
    .bar{font:14px/1.4 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#e5e7eb;background:#111827;
      border:1px solid #374151;border-radius:14px;box-shadow:0 12px 32px rgba(0,0,0,.35);padding:14px 16px;
      width:320px;box-sizing:border-box;animation:in .18s ease-out;text-align:left}
    @keyframes in{from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}
    .top{display:flex;align-items:center;gap:10px;margin-bottom:6px}
    .logo{width:26px;height:26px;border-radius:8px;background:linear-gradient(135deg,#6366f1,#8b5cf6);
      display:grid;place-items:center;font-weight:700;color:#fff;font-size:13px;flex:none}
    .title{font-weight:600;flex:1}
    button.x{all:unset;cursor:pointer;color:#9ca3af;font-size:18px;line-height:1;padding:0 4px}
    button.x:hover{color:#fff}
    .sub{color:#9ca3af;font-size:13px;margin:0 0 12px 36px;overflow-wrap:anywhere}
    .row{display:flex;gap:8px;justify-content:flex-end}
    button.b{all:unset;cursor:pointer;padding:7px 14px;border-radius:9px;font-weight:600;font-size:13px}
    button.b:focus-visible,button.x:focus-visible{outline:2px solid #a5b4fc;outline-offset:2px}
    button.b.primary{background:#6366f1;color:#fff}button.b.primary:hover{background:#4f46e5}
    button.b.ghost{color:#d1d5db;background:#1f2937}button.b.ghost:hover{background:#374151}`;

  let barHost = null;

  function removeBar() {
    if (barHost) barHost.remove();
    barHost = null;
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text) n.textContent = text;
    return n;
  }

  function showSaveBar(info) {
    removeBar();
    barHost = document.createElement('div');
    barHost.style.cssText =
      'all:initial;position:fixed;top:16px;right:16px;left:auto;bottom:auto;margin:0;padding:0;border:0;' +
      'background:transparent;overflow:visible;z-index:2147483647;display:block;width:auto;height:auto;';
    const root = barHost.attachShadow({ mode: 'closed' });
    // A constructed stylesheet is not blocked by the page's Content-Security-Policy.
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(BAR_CSS);
      root.adoptedStyleSheets = [sheet];
    } catch {
      root.append(el('style', null, BAR_CSS));
    }

    const bar = el('div', 'bar');
    bar.setAttribute('role', 'dialog');
    bar.setAttribute('aria-label', 'FillUp');
    const top = el('div', 'top');
    const x = el('button', 'x', '×');
    x.title = 'Not now';
    x.setAttribute('aria-label', 'Not now');
    top.append(el('div', 'logo', 'F'), el('div', 'title', info.isUpdate ? 'Update saved password?' : 'Save this login to FillUp?'), x);
    const sub = el('div', 'sub', `${info.site}${info.username ? ' · ' + info.username : ''}`);
    const row = el('div', 'row');
    const save = el('button', 'b primary', info.isUpdate ? 'Update' : 'Save');
    if (!info.isUpdate) {
      const never = el('button', 'b ghost', 'Never for this site');
      never.addEventListener('click', act('never'));
      row.append(never);
    }
    row.append(save);
    bar.append(top, sub, row);
    root.append(bar);

    function act(action) {
      return (e) => {
        if (!e.isTrusted) return; // ignore clicks faked by page scripts
        try {
          chrome.runtime.sendMessage({ type: 'fillup:pendingAction', action }).catch(() => {});
        } catch {
          /* extension reloaded */
        }
        removeBar();
      };
    }
    save.addEventListener('click', act('save'));
    x.addEventListener('click', act('dismiss'));

    document.documentElement.appendChild(barHost);
    // Show it above page dialogs too (top layer), where supported.
    try {
      barHost.popover = 'manual';
      barHost.showPopover();
    } catch {
      /* older browser: the z-index is enough */
    }
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'fillup:showSaveBar' && typeof msg.site === 'string') showSaveBar(msg);
  });

  // After a login form submits, the page usually navigates. Ask whether a save is pending.
  function askPending() {
    try {
      chrome.runtime.sendMessage({ type: 'fillup:getPending' })
        .then((r) => { if (r && r.ok && r.pending) showSaveBar(r.pending); })
        .catch(() => {});
    } catch {
      /* extension context invalidated */
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', askPending, { once: true });
  else askPending();
})();
