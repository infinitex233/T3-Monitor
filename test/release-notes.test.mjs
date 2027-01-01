import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { releaseNotes } from '../.github/release-notes.mjs';
import { releasePath } from '../shared/release-archive.mjs';

const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
const { version } = JSON.parse(read('package.json'));
const tag = 'v' + version;
const changelog = read('CHANGELOG.md').replaceAll('\r\n', '\n');

test('release body is the current bilingual changelog section without the version heading', () => {
  const notes = releaseNotes(changelog.replaceAll('\n', '\r\n'), version, tag);
  assert.equal(notes, changelog.split(/^## /m)[1].slice(tag.length).trim() + '\n');
  assert.ok(notes.startsWith('### 更新内容\n'));
  assert.ok(notes.includes("\n### What's Changed\n"));
  assert.ok(notes.endsWith('...' + tag + ')\n'));
  assert.ok(releasePath('CHANGELOG.md'));
});

test('release preparation blocks stale versions, missing translations and wrong compare links', () => {
  assert.throws(() => releaseNotes(changelog, version, tag + '-rc'), /tag/);
  assert.throws(() => releaseNotes(changelog.replace('## ' + tag, '## v0.0.0'), version, tag), /previous/);
  assert.throws(() => releaseNotes(changelog.replace("### What's Changed", '### English'), version, tag), /headings/);
  assert.throws(() => releaseNotes(changelog.replace('1. **', '1. '), version, tag), /headlines/);
  assert.throws(() => releaseNotes(changelog.replace(/\n\d+\. [^\n]+\n+### What's Changed/, "\n\n### What's Changed"), version, tag), /counts|headlines/);
  assert.throws(() => releaseNotes(changelog.replace('...' + tag, '...main'), version, tag), /link/);
});
