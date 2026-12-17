// Safe HTML templating. Every interpolated value is escaped unless it is a
// SafeHTML instance (produced by html`` itself or by raw()). Arrays are joined.
// Never build markup by string concatenation of user data — use html``.

class SafeHTML {
  constructor(s) { this.s = s; }
  toString() { return this.s; }
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;', '`': '&#96;' };

export function escapeHTML(v) {
  return String(v).replace(/[&<>"'`]/g, (c) => ESC[c]);
}

function render(v) {
  if (v == null || v === false) return '';
  if (v instanceof SafeHTML) return v.s;
  if (Array.isArray(v)) return v.map(render).join('');
  return escapeHTML(v);
}

export function html(strings, ...values) {
  let out = strings[0];
  for (let i = 0; i < values.length; i++) out += render(values[i]) + strings[i + 1];
  return new SafeHTML(out);
}

// Only for markup you constructed yourself (never user input).
export function raw(s) { return new SafeHTML(String(s)); }

export function mount(el, tpl) { el.innerHTML = render(tpl); }
