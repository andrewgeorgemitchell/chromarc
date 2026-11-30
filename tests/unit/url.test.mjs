import assert from 'node:assert/strict';
import { test } from 'node:test';
import { resolveInput } from '../../extension/url.js';

const url = (value) => ({ kind: 'url', url: value });
const search = (text) => ({ kind: 'search', text });

test('blank input does nothing', () => {
  assert.equal(resolveInput(''), null);
  assert.equal(resolveInput('   '), null);
});

test('full http(s) URLs pass through', () => {
  assert.deepEqual(resolveInput('https://example.com/a?b=1'), url('https://example.com/a?b=1'));
  assert.deepEqual(resolveInput('http://intranet'), url('http://intranet/'));
});

test('bare domains get https', () => {
  assert.deepEqual(resolveInput('example.com'), url('https://example.com/'));
  assert.deepEqual(resolveInput('  github.com/anthropics  '), url('https://github.com/anthropics'));
  assert.deepEqual(resolveInput('münchen.de'), url('https://xn--mnchen-3ya.de/'));
});

test('local addresses get http', () => {
  assert.deepEqual(resolveInput('localhost:3000'), url('http://localhost:3000/'));
  assert.deepEqual(resolveInput('127.0.0.1:8080/x'), url('http://127.0.0.1:8080/x'));
  assert.deepEqual(resolveInput('app.localhost'), url('http://app.localhost/'));
});

test('everything else is a search', () => {
  assert.deepEqual(resolveInput('weather'), search('weather'));
  assert.deepEqual(resolveInput('what is arc'), search('what is arc'));
  assert.deepEqual(resolveInput('v1.2'), search('v1.2'));
  assert.deepEqual(resolveInput('user@example.com'), search('user@example.com'));
});

test('non-web schemes are searched, never opened', () => {
  assert.deepEqual(resolveInput('javascript:alert(1)'), search('javascript:alert(1)'));
  assert.deepEqual(resolveInput('file:///etc/passwd'), search('file:///etc/passwd'));
  assert.deepEqual(resolveInput('data:text/html,hi'), search('data:text/html,hi'));
});
