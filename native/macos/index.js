'use strict';

const fs = require('node:fs');
const path = require('node:path');

function loadMacOsNativeAddon() {
  if (process.platform !== 'darwin') return null;

  const candidates = [
    path.join(__dirname, 'build', 'Release', 'teka_macos.node'),
    ...(process.resourcesPath
      ? [path.join(process.resourcesPath, 'native', 'teka_macos.node')]
      : []),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }
  return null;
}

module.exports = { loadMacOsNativeAddon };
