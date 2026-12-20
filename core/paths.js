'use strict';
/*
 * Where the core finds its neighbours. Source tree: verso/{core,static,sync,extensions}. Installed desktop
 * app: app/{core,shared,sync,extensions} (the shared editor is copied as "shared").
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const first = (...names) => names.map(n => path.join(ROOT, n)).find(d => fs.existsSync(d)) || path.join(ROOT, names[0]);

const STATIC = first('static', 'shared');
const SYNC = path.join(ROOT, 'sync');
const EXTENSIONS = process.env.VERSO_EXTENSIONS || path.join(ROOT, 'extensions');

module.exports = {
  ROOT, STATIC, SYNC, EXTENSIONS,
  zip: () => require(path.join(STATIC, 'zip.js')),
  verso: () => require(path.join(STATIC, 'verso.js')),
};
