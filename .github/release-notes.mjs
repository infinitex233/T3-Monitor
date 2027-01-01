import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function releaseNotes(changelog, version, tag) {
  if (!/^v\d+\.\d+\.\d+$/.test(tag) || tag !== 'v' + version) {
    throw new Error('Release tag must match the package version');
  }

  const text = changelog.replaceAll('\r\n', '\n');
  const [current, previous] = text.matchAll(/^## (v\d+\.\d+\.\d+)$/gm);
  if (current?.[1] !== tag || !previous || previous[1] === tag) {
    throw new Error('Expected the release and previous version at the top of CHANGELOG.md');
  }
  const body = text.slice(current.index + current[0].length, previous.index).trim();
  const compare = '[Full Changelog](https://github.com/infinitex233/T3-Monitor/compare/' +
    previous[1] + '...' + tag + ')';
  if (!body.endsWith(compare)) throw new Error('Expected final link ' + compare);

  const sections = body.slice(0, -compare.length).trim().split(/^### /m);
  if (sections.length !== 3 || sections[0] || !sections[1].startsWith('更新内容\n') ||
      !sections[2].startsWith("What's Changed\n")) {
    throw new Error('Expected Chinese and English release headings in order');
  }
  const counts = sections.slice(1).map(section => {
    const items = section.split('\n').slice(1).filter(line => /^\d+\. /.test(line));
    if (!items.length || items.some((line, i) => !line.startsWith((i + 1) + '. **') ||
        !/^\d+\. \*\*[^*]+\*\*\s*\S/.test(line))) {
      throw new Error('Use numbered release items with bold headlines');
    }
    return items.length;
  });
  if (counts[0] !== counts[1]) throw new Error('Release translations must have matching item counts');
  return body + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const read = name => readFileSync(new URL('../' + name, import.meta.url), 'utf8');
  const { version } = JSON.parse(read('package.json'));
  process.stdout.write(releaseNotes(read('CHANGELOG.md'), version, process.argv[2]));
}
