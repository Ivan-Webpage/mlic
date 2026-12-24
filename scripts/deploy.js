// 一鍵部署腳本：
//   1) 產生 sitemap.xml + prerender 路由清單；依序 build browser（ng build）→ build server
//      （ng run mlic:server）→ 用 scripts/prerender.js 把每個路由渲染成實體的靜態 HTML
//      （跟舊部署一樣，GitHub Pages 上每個網址都是真正的 200，不是 404 fallback），
//      再檢查每篇文章的靜態頁有正文，browser 產物補上一份 404.html 當保險
//   2) git push origin HEAD:main 把目前分支的內容推到遠端 main 分支
//   3) gh-pages -d dist/mlic/browser 把 build 產物推到 gh-pages 分支
//
// 為什麼不直接跑 `ng run mlic:prerender`：那個內建 builder 會同時跑 browser＋server 兩個
// webpack build，記憶體峰值約 1.3GB 以上，在記憶體受限的環境（例如 UnieAI 雲端沙盒 cgroup
// 上限 1.5GB）會被 OOM killer 砍掉。這裡改成依序 build 再自己渲染（細節見 scripts/prerender.js）。
//
// GitHub Pages 的 "Custom domain" 之所以每次 push 後被重設，是因為部署內容裡沒有
// CNAME 檔案。這支腳本每次都會透過 angular.json 的 asset glob 把 src/CNAME
// 複製進 dist/mlic/browser，所以 gh-pages 分支每次都會帶著 CNAME 一起發佈，
// GitHub 就會自動記住自訂網域，不需要每次手動回 GitHub 設定重填。
const { execSync } = require('child_process');
const fs = require('fs');

// 記憶體受限環境（cgroup 上限 < 3GB，例如 UnieAI 雲端沙盒 1.5GB）：依序 build 時再把 Angular
// 的 worker 數與 Node heap 壓低，避免單一 build 也超過上限。一般電腦（沒有 cgroup 上限或
// 上限 >= 3GB）維持 Angular 預設值，速度不受影響。
const LOW_MEMORY_THRESHOLD_BYTES = 3 * 1024 ** 3;
const CGROUP_LIMIT_FILES = ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes'];

function cgroupMemoryLimitBytes(files = CGROUP_LIMIT_FILES) {
  for (const file of files) {
    try {
      const raw = fs.readFileSync(file, 'utf8').trim();
      if (raw === 'max') continue; // cgroup v2 沒有上限
      const bytes = Number(raw);
      // cgroup v1 沒有上限時會是接近 2^63 的大數，當成沒有上限
      if (Number.isFinite(bytes) && bytes > 0 && bytes < 2 ** 53) return bytes;
    } catch {
      // 檔案不存在或不能讀就換下一個
    }
  }
  return null;
}

function lowMemoryEnv(env = process.env, limit = cgroupMemoryLimitBytes()) {
  if (limit === null || limit >= LOW_MEMORY_THRESHOLD_BYTES) return { limit, env: null };
  const nodeOptions = env.NODE_OPTIONS || '';
  return {
    limit,
    env: {
      NG_BUILD_MAX_WORKERS: env.NG_BUILD_MAX_WORKERS || '1',
      NG_BUILD_PARALLEL_TS: env.NG_BUILD_PARALLEL_TS || 'false',
      NODE_OPTIONS: nodeOptions.includes('--max-old-space-size')
        ? nodeOptions
        : `${nodeOptions} --max-old-space-size=1024`.trim(),
    },
  };
}

function run(cmd, extraEnv) {
  console.log(`\n$ ${cmd}`);
  execSync(cmd, {
    stdio: 'inherit',
    env: extraEnv ? { ...process.env, ...extraEnv } : process.env,
  });
}

function tryGetOutput(cmd) {
  try {
    return execSync(cmd, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

function deploy() {
  const dirty = tryGetOutput('git status --porcelain');
  if (dirty) {
    console.warn('\n⚠️  注意：目前有尚未 commit 的變更，這些變更不會被 push 到 main（git push 只會送出已經 commit 的內容）：');
    console.warn(dirty);
  }

  const { limit, env: buildEnv } = lowMemoryEnv();
  console.log('\n=== 1) 產生路由清單 + 依序建置 + Prerender 所有頁面 ===');
  if (buildEnv) {
    console.log(
      `ℹ️  偵測到 cgroup 記憶體上限 ${Math.round(limit / 1024 ** 2)} MB（低於 ${LOW_MEMORY_THRESHOLD_BYTES / 1024 ** 2} MB），` +
        `建置與 prerender 改用低記憶體設定：${JSON.stringify(buildEnv)}`
    );
  }
  run('npm run generate-sitemap');
  run('node scripts/generate-prerender-routes.js');
  run('npx ng build', buildEnv);
  // server bundle 只給 prerender 用、不會部署到 gh-pages，所以關掉最佳化（terser JavaScript
  // optimizer）與 source map：功能完全相同，但少掉 optimizer worker 的記憶體峰值（在 1.5GB
  // cgroup 裡 production 最佳化單獨就會被 OOM kill），建置也比較快。
  run('npx ng run mlic:server --optimization=false --source-map=false', buildEnv);
  run('node scripts/prerender.js', buildEnv);
  run('node scripts/check-prerender.js'); // 有文章沒正文就中止，不會推送
  run('node scripts/copy-404.js');

  console.log('\n=== 2) Push 原始碼到 origin main ===');
  run('git push origin HEAD:main');

  console.log('\n=== 3) 部署 dist/mlic/browser 到 gh-pages 分支 ===');
  // --cname 是雙重保險：即使 dist 裡的 CNAME 檔案不知為何漏掉，gh-pages 套件仍會自己補上
  // --nojekyll 避免 GitHub Pages 用 Jekyll 處理輸出內容（Angular 的靜態檔案不需要，也可能被誤判）
  run('npx gh-pages -d dist/mlic/browser -m "deploy: update site" --nojekyll --cname marketingliveincode.com');

  console.log('\n✅ 部署完成！');
  console.log('- 原始碼已推到 origin/main');
  console.log('- dist/mlic/browser 已推到 gh-pages 分支（含 CNAME，自訂網域設定不會再被重設）');
  console.log('- 第一次部署後，記得到 GitHub repo 的 Settings > Pages 確認 Source 是 "gh-pages" 分支、Custom domain 顯示 marketingliveincode.com');
}

if (require.main === module) {
  try {
    deploy();
  } catch (err) {
    console.error('\n❌ 部署過程中發生錯誤，已中止：', err.message);
    process.exit(1);
  }
}

module.exports = { cgroupMemoryLimitBytes, lowMemoryEnv, LOW_MEMORY_THRESHOLD_BYTES };
