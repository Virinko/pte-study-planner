import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function* sources(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(?:css|vue|[cm]?[jt]sx?|html)$/i.test(path)) yield path;
  }
}

// Preserve line numbers, including when a comment separates a property and value.
function withoutComments(source, path) {
  const blank = comment => comment.replace(/[^\n]/g, ' ');
  const text = source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\//g, blank);
  if (path.endsWith('.css')) return text;
  return text.replace(/(?<!:)\/\/[^\n]*/g, blank);
}

// Match declarations and assignments, including quoted object keys and SVG attributes.
const weight = /(?<![\w$-])['"]?font-?weight['"]?\s*[:=]\s*['"`]?\s*(bold(?:er)?|\d+(?:\.\d+)?)(?![\w.-])/gi;
// CSS shorthand and canvas fonts have a size after the optional weight.
const font = /(?<![\w$-])['"]?font['"]?\s*[:=]\s*['"`]?\s*(?:(?:italic|oblique|normal|small-caps)\s+)*(bold(?:er)?|\d+(?:\.\d+)?)\s+(?=\d*\.?\d+(?:[a-z]+|%))/gi;

let errors = 0;
for (const path of ['index.html', ...sources('src')]) {
  const text = withoutComments(readFileSync(path, 'utf8'), path);
  for (const pattern of [weight, font]) {
    for (const match of text.matchAll(pattern)) {
      const value = match[1];
      if (!/^bold/i.test(value) && Number(value) < 700) continue;
      const line = text.slice(0, match.index).split('\n').length;
      console.error(`${path}:${line} 禁用字重 ${value}，请使用 400–600`);
      errors++;
    }
  }
}
if (errors) process.exitCode = 1;
else console.log('字重检查通过');
