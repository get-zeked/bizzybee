// Run with node --test tests/booking.test.mjs. No mail client or network access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../book.html', import.meta.url), 'utf8');
const scripts = Array.from(html.matchAll(/<script>([\s\S]*?)<\/script>/g), m => m[1]);
const handler = scripts.find(s => s.includes("getElementById('bookForm')"));

function page(respond) {
  const events = {};
  const requests = [];
  const location = { search: '', href: 'book.html' };
  function element(value = '') {
    return {
      value, style: {}, classList: new Set(), disabled: false,
      setAttribute(k, v) { this[k] = v; },
      focus() { this.focused = true; }, scrollIntoView() {}
    };
  }
  const ids = Object.fromEntries([...html.matchAll(/<[^>]+\bid="([^"]+)"[^>]*>/g)]
    .map(([tag, id]) => [id, { ...element(), hidden: /\bhidden\b/.test(tag) }]));
  const button = element();
  const form = ids.bookForm;
  for (const [, name] of html.matchAll(/<(?:input|select|textarea) [^>]*?name="([^"]+)"/g)) {
    form[name] = element();
  }
  form.name.value = 'River';
  form.business.value = 'Hill & Grove';
  form.email.value = 'river@example.invalid';
  form.notes.value = 'Afternoon? #2';
  form.querySelector = selector => selector === '[type=submit]' ? button : null;
  form.querySelectorAll = () => [{value: 'bea'}];
  form.addEventListener = (type, fn) => { events[type] = fn; };
  const context = {
    document: { getElementById: id => ids[id] }, location, URLSearchParams, window: {},
    fetch: async (url, options) => { requests.push({url, options}); return respond(); }
  };
  runInNewContext(scripts.find(s => s.includes('window.BB =')), context);
  if (respond) context.window.BB.api = '/api';
  runInNewContext(handler, context);
  return {
    form, ids, button, requests, location,
    submit() { events.submit({preventDefault() {}}); },
    received() { return ids.bookDone.classList.has('on'); }
  };
}

test('Closing the draft leaves an editable request and no receipt', () => {
  const p = page();
  p.submit();
  const draft = new URL(p.location.href);
  assert.equal(draft.protocol, 'mailto:');
  assert.equal(draft.searchParams.get('subject'), 'Book a call: Hill & Grove');
  assert.match(draft.searchParams.get('body'), /Bees: Bea[\s\S]*Afternoon\? #2/);
  assert.equal(p.received(), false);
  assert.notEqual(p.form.style.display, 'none');
  assert.equal(p.ids.doneNote.hidden, false);
  assert.equal(p.ids.doneNote.focused, true);
  assert.match(html, /id="doneNote"[^>]*>[\s\S]*?Closing the draft won’t send your request[\s\S]*?<a [^>]*href="mailto:/);
  assert.equal(p.form.email.value, 'river@example.invalid');
  p.form.notes.value = 'Tuesday';
  p.submit();
  assert.match(new URL(p.location.href).searchParams.get('body'), /Tuesday$/);
  assert.equal(p.requests.length, 0);
});

test('A blocked email handler leaves the fallback visible without a receipt', () => {
  const p = page();
  Object.defineProperty(p.location, 'href', {set() { /* no registered email app */ }});
  p.submit();
  assert.equal(p.ids.doneNote.hidden, false);
  assert.equal(p.received(), false);
  assert.equal(p.button.disabled, false);
});

test('An invalid email keeps the draft closed and focuses the invalid field', () => {
  const p = page();
  p.form.email.value = 'river';
  p.submit();
  assert.equal(p.location.href, 'book.html');
  assert.equal(p.form.email.focused, true);
  assert.equal(p.ids.bookErr.hidden, false);
  assert.equal(p.received(), false);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
for (const [label, respond] of [
  ['network failure', () => { throw Error('offline'); }],
  ['HTTP failure', () => ({ok: false, json: async () => ({ok: true})})],
  ['delivery declined', () => ({ok: true, json: async () => ({ok: false})})],
  ['invalid JSON', () => ({ok: true, json: async () => { throw SyntaxError(); }})],
  ['ambiguous reply', () => ({ok: true, json: async () => ({ok: 'false'})})]
]) {
  test(label + ' leaves the form ready to retry', async () => {
    const p = page(respond);
    p.submit();
    await settle();
    assert.equal(p.received(), false);
    assert.equal(p.ids.bookErr.hidden, false);
    assert.equal(p.button.disabled, false);
    assert.equal(p.form.notes.value, 'Afternoon? #2');
  });
}

test('Only a positive response confirms a request, without reserving a time', async () => {
  const p = page(() => ({ok: true, json: async () => ({ok: true})}));
  p.submit();
  assert.equal(p.button.disabled, true);
  assert.equal(p.received(), false);
  p.submit();
  await settle();
  assert.equal(p.requests.length, 1);
  assert.equal(p.requests[0].url, '/api/book');
  assert.equal(p.requests[0].options.method, 'POST');
  assert.equal(p.received(), true);
  assert.equal(p.ids.bookDone.focused, true);
  assert.equal(p.ids.doneNote.hidden, true);
  assert.match(html, /<h2>Call request received[.]?<\/h2>/);
  assert.match(html, /No time is booked yet/);
});
