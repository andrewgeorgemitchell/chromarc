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

test('non-web schemes are never opened', () => {
  assert.deepEqual(resolveInput('javascript:alert(1)'), { kind: 'unsupported', text: 'javascript:alert(1)' });
  assert.deepEqual(resolveInput('data:text/html,hi'), { kind: 'unsupported', text: 'data:text/html,hi' });
  assert.deepEqual(resolveInput('file:///etc/passwd'), { kind: 'unsupported', text: 'file:///etc/passwd' });
  assert.deepEqual(resolveInput('ftp://example.com'), { kind: 'unsupported', text: 'ftp://example.com' });
  assert.deepEqual(resolveInput('https://'), { kind: 'unsupported', text: 'https://' });
});

test('pasted addresses with spaces still open', () => {
  assert.deepEqual(resolveInput('https://example.com/my file.pdf'), url('https://example.com/my%20file.pdf'));
});

test('typed hosts and ports are kept as typed', () => {
  assert.deepEqual(resolveInput('94110'), search('94110'));
  assert.deepEqual(resolveInput('example.com:80'), url('https://example.com:80/'));
  assert.deepEqual(resolveInput('example.com:8443/x'), url('https://example.com:8443/x'));
  assert.deepEqual(resolveInput('[::1]:3000'), url('http://[::1]:3000/'));
  assert.deepEqual(resolveInput('127.1'), search('127.1'));
  assert.deepEqual(resolveInput('94110.'), search('94110.'));
});

test('scheme without slashes', () => {
  assert.deepEqual(resolveInput('https:example.com/reset?token=abc'), url('https://example.com/reset?token=abc'));
  assert.deepEqual(resolveInput('file:/Users/alice/private.pdf'), { kind: 'unsupported', text: 'file:/Users/alice/private.pdf' });
  assert.deepEqual(resolveInput('site:example.com'), search('site:example.com'));
});

test('international and unusual hosts', () => {
  assert.equal(resolveInput('उदाहरण.भारत').kind, 'url');
  assert.equal(resolveInput('例え。テスト').kind, 'url');
  assert.deepEqual(resolveInput('example.com.'), url('https://example.com./'));
  assert.deepEqual(resolveInput('localhost.'), url('http://localhost./'));
  assert.deepEqual(resolveInput('EXAMPLE.COM/Path'), url('https://example.com/Path'));
});

test('only text matching the address grammar opens', () => {
  const unsupported = (text) => ({ kind: 'unsupported', text });
  assert.deepEqual(resolveInput('sftp://user:pass@host.example/x'), unsupported('sftp://user:pass@host.example/x'));
  assert.deepEqual(resolveInput('com.vendor.app://sign-in?code=1'), unsupported('com.vendor.app://sign-in?code=1'));
  assert.deepEqual(resolveInput('/example.com/reset?token=1'), search('/example.com/reset?token=1'));
  assert.deepEqual(resolveInput('//example.com/x'), search('//example.com/x'));
  assert.deepEqual(resolveInput('example%2ecom'), search('example%2ecom'));
  assert.deepEqual(resolveInput('example.com\\path'), search('example.com\\path'));
  assert.deepEqual(resolveInput('C:\\Users\\me'), search('C:\\Users\\me'));
  assert.deepEqual(resolveInput('http:123'), unsupported('http:123'));
  assert.deepEqual(resolveInput('https:/x'), unsupported('https:/x'));
  assert.deepEqual(resolveInput('-bad.com'), search('-bad.com'));
});

test('the parsed host must be the kind of host that was typed', () => {
  const sneaky = '94110.\u3164\u3164';
  assert.deepEqual(resolveInput(sneaky), search(sneaky));
  assert.deepEqual(
    resolveInput('https:example.com:65536/reset?token=1'),
    { kind: 'unsupported', text: 'https:example.com:65536/reset?token=1' },
  );
  assert.deepEqual(resolveInput('app。localhost:3000'), url('http://app.localhost:3000/'));
});
