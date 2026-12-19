#!/usr/bin/env node
const saavnClient = require('../lib/saavnClient');

async function main() {
  const timeoutArg = Number(process.env.JIOSAAVN_PROBE_TIMEOUT_MS || 8000);
  const minHealthy = Number(process.env.JIOSAAVN_MIN_HEALTHY_MIRRORS || 2);
  const report = await saavnClient.probeMirrors({ timeout: timeoutArg, bypassCache: true });

  console.log(`JioSaavn Mirror Verification (${report.checkedAt})`);
  console.log(`Status: ${report.status} (${report.healthyCount}/${report.totalMirrors} healthy)\n`);

  for (const mirror of report.mirrors) {
    const badge = mirror.ok ? 'PASS' : 'FAIL';
    console.log(
      `[${badge}] (${mirror.adapter}) ${mirror.url} — ${mirror.latencyMs}ms ` +
      `(search=${mirror.searchOk}, song=${mirror.songOk}, stream=${mirror.hasPlayableStream})`
    );
    if (mirror.error) {
      console.log(`       error: ${mirror.error}`);
    }
  }

  const required = Math.min(minHealthy, report.totalMirrors);
  if (report.healthyCount < required) {
    console.error(`\nMirror verification failed: expected at least ${required} healthy mirrors, got ${report.healthyCount}.`);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Mirror verification crashed:', err);
  process.exit(1);
});
