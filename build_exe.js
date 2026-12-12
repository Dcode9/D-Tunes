const fs = require('fs');
const path = require('path');
const {
  ROOT_DIR,
  STANDALONE_OUTPUT_DIR,
  getStandaloneConfig,
  prepareDesktopAssets
} = require('./scripts/electron-builder.config.js');

async function build({ unpackedOnly = process.argv.includes('--dir') } = {}) {
  prepareDesktopAssets();

  console.log('--- Packaging D-Tunes Standalone Windows Desktop App (electron-builder) ---');
  const builder = require('electron-builder');

  const outDir = path.join(ROOT_DIR, STANDALONE_OUTPUT_DIR);
  if (fs.existsSync(outDir)) {
    fs.rmSync(outDir, { recursive: true, force: true });
  }

  const config = getStandaloneConfig({ unpackedOnly });
  const targetName = unpackedOnly ? 'dir' : 'portable';
  const results = await builder.build({
    targets: builder.Platform.WINDOWS.createTarget([targetName], builder.Arch.x64),
    config
  });

  console.log('--- Standalone Windows Package Complete! ---');
  console.log('Output Directory:', outDir);
  console.log('Artifacts:', results);
  return results;
}

if (require.main === module) {
  build().catch((err) => {
    console.error('Build failed:', err);
    process.exit(1);
  });
}

module.exports = { build };
